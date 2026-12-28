# Jarvis: project context

Why things are set up the way they are. `CLAUDE.md` has the day-to-day rules, and the README covers setup and the tool list.

## Purpose

A personal voice assistant. I talk to Claude in the Claude app's voice mode, and this repo is the remote MCP server that gives Claude my own tools. It should feel like a normal Claude voice conversation that can also act on my calendar, notes and spending.

## Constraints

- **Free wherever possible.** Conversations run on my Claude plan and everything else on free tiers. Paid Claude API use is only for background jobs, such as scheduled reports.
- **Lean.** On-demand features over constant notifications.
- **Spoken output.** Every tool result is read aloud, so replies are short and natural to say.
- **Never send email.** Gmail may only ever get search, read and create-draft tools. I review and send drafts myself.
- **Public repo.** Secrets, personal details and unfixed security holes stay out of docs and issues, and secrets stay out of code.

## Architecture

- **Front end:** the Claude app, connected through a custom connector. It's the only way to use the tools.
- **Server:** one Cloudflare Worker on the free plan, named `voice-assistant`.
- **Storage:** D1 for bank data. KV for OAuth clients, grants and tokens.
- **Background work:** a Cloudflare Queue for bank syncing, plus hourly and daily cron triggers.
- **Notifications:** a Telegram bot, chosen over SMS because it's free.
- **Bank data:** Plaid. See [PLAID_PLAN.md](PLAID_PLAN.md).

| Folder       | What's in it                                                  |
| ------------ | ------------------------------------------------------------- |
| `src/tools/` | One file per tool, plus helpers the calendar tools share      |
| `src/lib/`   | Clients for outside APIs, and date, repeat and crypto helpers |
| `src/bank/`  | Bank connections, syncing, queries and the spending page      |
| `src/auth/`  | Google sign-in, the allowed account and token refresh         |

## Decisions

### Tools

- **Tool shape.** Each tool is a `defineTool({ ... })` object in its own file, listed in `src/tools/index.ts`. Handlers are plain functions, so tests call them directly.
- **Per-request server.** The Agents SDK's stateless handler doesn't receive bindings, so `src/index.ts` builds it per request and passes `env` and the signed-in user to each tool.
- **Errors.** Outside API calls return typed results, never throw, and time out after 10 seconds (Plaid calls may take longer). Spoken errors are fixed, friendly sentences; details go only to logs.
- **Notes** go to Telegram in HTML mode with all user text escaped. The bot token is part of the request URL, so URLs are never logged.
- **Reminders** use the Claude iOS app's built-in Reminders access, and web search uses Claude's own. Neither needs a Jarvis tool. Reminders are for things to do at a set time; notes are for ideas.
- **`ping` stays** as a connection check for when something breaks.

### Sign-in

- **OAuth.** `@cloudflare/workers-oauth-provider` protects `/mcp`. Claude registers itself, so the connector's client ID and secret stay empty.
- **One allowed account.** Only `ALLOWED_EMAIL`, verified by Google, can sign in. It's checked before a grant is issued and on every request, and nobody gets in if it's unset.
- **Google tokens live in the encrypted OAuth grant**, not in a separate KV entry. Jarvis's access token expires 5 minutes before Google's, so Claude's refresh also refreshes Google. If Google access is revoked, the grant is too, and Claude asks me to sign in again. A grant lasts as long as it's used at least every 90 days.
- **Narrow scopes:** identity (`openid email`), `calendar.calendarlist.readonly` and `calendar.events`.
- **The Google consent screen is published but unverified.** Testing mode would end the sign-in every 7 days. The cost is an "unverified app" warning. Google requires the public home and privacy pages at `/` and `/privacy`. Uploading a logo would force verification, so there isn't one.
- **Preview URLs are off**, so old versions can't be reached at their own addresses.

### Calendar

- **Jarvis over the phone's calendar.** Claude on iPhone can also use the device calendar, so tool names start with `jarvis_` and their descriptions tell Claude to prefer them. My "Instructions for Claude" setting in the Claude app says the same.
- **Calendars are matched by name, live from Google.** Matching ignores case, spaces, punctuation and a trailing "calendar", because speech-to-text varies. No calendar IDs are stored. The default calendar, nicknames and calendars that get automatic Meet links are settings in `wrangler.jsonc`.
- **Dates.** Tool descriptions include today's date and time zone, so Claude can work out "next Thursday". Times go to Google as wall-clock time plus an IANA time zone, so Google handles daylight saving. Every change is read back with its full date and time.
- **Finding events.** By words in the title, on the given day or in the next 31 days, on calendars I can edit. If different events match, Jarvis lists them and asks which one.
- **Edits happen in place**, which keeps the event's ID and Meet link. A time-only change keeps its length.
- **Repeating events.** Edits and deletes affect one occurrence unless I say all of them, but changing or stopping the repeat always applies to the whole series. Stopping keeps past occurrences. If a weekly repeat doesn't include the event's current day, the event moves to the first chosen day, so Google doesn't keep a stray occurrence.
- **Google's limits.** A whole series can change time but not day, and only a whole series can move to another calendar.
- **Meet links** are never read aloud. Each request has a random ID, so a retry can't create a second link.

### Bank

Scope, maintenance rules and Plaid-specific decisions are in [PLAID_PLAN.md](PLAID_PLAN.md).

- **Connecting a bank.** A tool sends a Plaid Hosted Link to Telegram and never speaks it. Plaid hosts the bank sign-in, so there's no redirect URI to register. Connecting the same bank twice is refused because duplicates are billed. Reconnecting repairs the existing connection.
- **Routes outside OAuth.** `POST /plaid/webhook` acts only on a verified Plaid signature. `/spending` is an empty page whose data needs a signed token that lasts 15 minutes and travels in the URL fragment, so it never reaches server logs. No route gives unauthenticated access to a tool.
- **Encryption.** Plaid tokens are encrypted with AES-GCM, using keys derived from `JARVIS_SECRET_KEY` with one key per purpose. Changing that secret, or renaming a purpose, makes stored bank connections unreadable.
- **Syncing within 10 ms of CPU.** Webhooks and cron jobs only add work to the queue. Each queue job stages one page of transactions, and a single atomic write applies them all with the new cursor. Nothing partial is visible, and duplicate deliveries do nothing. The hourly cron finishes bank connections whose webhook was missed and revives stuck syncs; the daily one catches up.
- **Detailed records.** Jarvis stores as much transaction detail as Plaid gives, plus balances cached after each sync, so Claude can reason over it. Results are one record per line with "in" or "out" spelled out. Raising `DATA_VERSION` in `src/bank/store.ts` re-syncs existing connections once, without a new bank login.
- **What counts as spending.** Purchases minus refunds. Transfers, loan and card payments and income are left out, so paying off a credit card from a checking account isn't counted twice. Low-confidence categories show as "Uncategorized".

### Working on the code

- **Testing.** Vitest runs in the Workers runtime with fake secrets and outside APIs mocked. Plaid also has end-to-end tests against its real Sandbox.
- **Issues and specs live in GitHub Issues**, with the five default triage labels. Setup is in `docs/agents/`.
- **Claude creates branches after asking.** It proposes a name, and once I agree it runs the git commands.

### Dropped ideas

Don't rebuild these without a new reason.

- **"Hey Jarvis"** (removed 2026-12-27). An iPhone Shortcut sent dictated text to an `/ask` endpoint, where the Worker ran its own Claude API tool loop. The Claude app turned out to be a smarter voice assistant, and `/ask` cost an extra public endpoint, a separately billed API key, a second saved copy of the Google sign-in and an exception to confirm-before-delete.
- **Whoop health data** (dropped 2026-11-01). No longer wanted.

## Open work

- **Expenses:** log spending by voice, add context to bank transactions ("that one was a gift"), a weekly report and budget alerts.
- **Gmail:** search, read and create drafts, with an optional Telegram message when a draft is ready.
- **Status tool:** replace `ping` with one that reports which integrations need reconnecting.
- **Maybe later:** a simple page for browsing notes, which would mean storing them.
