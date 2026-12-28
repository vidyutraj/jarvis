# Jarvis

A personal voice assistant. I talk to Claude in the Claude app's voice mode, and Jarvis gives Claude the tools to act: add and move calendar events, answer questions about my spending, and send notes to my phone.

> "Move dinner with Sam to 8, and what did I spend on food this month?"

Jarvis is a remote [MCP](https://modelcontextprotocol.io) server on Cloudflare Workers, written in TypeScript. It has one user, me, and runs on Cloudflare's free plan.

## How it works

```mermaid
flowchart LR
    You([Voice]) <--> Claude[Claude app]
    Claude <-->|MCP over OAuth| Worker[Jarvis on Cloudflare Workers]
    Worker <--> Google[Google Calendar]
    Worker --> Telegram[Telegram bot]
    Plaid[Plaid] -->|signed webhooks| Worker
    Worker -->|sync jobs| Queue[Queue]
    Queue --> D1[(D1)]
    D1 --> Worker
```

- **Claude does the thinking.** It turns speech into a tool call, and each tool's description tells it when to use the tool and how to prepare the input.
- **Every reply is written to be heard:** a sentence or two, with no IDs, links or raw errors. Lookups return a compact list for Claude to summarise.
- **Calendar changes happen live** through the Google Calendar API. Jarvis reads back the exact date and time, so a misheard request is easy to catch.
- **Bank transactions sync in the background.** Plaid sends a webhook when there is something new, and a queue imports it one small page at a time to stay within the free plan's 10 ms of CPU per run.

## Tools

| Tool                    | What it does                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `save_note`             | Tidies a spoken idea into a note and sends it to Telegram                                                                          |
| `jarvis_add_event`      | Adds an event, one-off or repeating, optionally with a Google Meet link                                                            |
| `jarvis_update_event`   | Changes an event: time, day, title, location, notes, calendar, Meet link or how it repeats                                         |
| `jarvis_delete_event`   | Deletes an event, after Claude confirms which one                                                                                  |
| `jarvis_get_events`     | Looks up what's on the calendar for a day or up to a week                                                                          |
| `jarvis_list_calendars` | Lists the available Google calendars                                                                                               |
| `jarvis_connect_bank`   | Connects a bank or card, or repairs a broken connection, through a Plaid link sent to Telegram                                     |
| `jarvis_spending`       | Totals spending for a period by category, merchant, subcategory or month                                                           |
| `jarvis_spending_page`  | Sends a short-lived link to a page of spending by category and month                                                               |
| `jarvis_transactions`   | Finds individual transactions by date, text, category, account, amount or direction                                                |
| `jarvis_accounts`       | Lists connected accounts with balances, history range and connection health                                                        |
| `ping`                  | Checks that the server is reachable                                                                                                |

## Security design

- **One user.** `/mcp` needs an OAuth token, which is only issued after signing in with Google. The signed-in email must match a single allowed address, checked at sign-in and again on every request. If no address is configured, nobody gets in.
- **Narrow Google access.** Jarvis can read the list of calendars and edit events. It can't change calendar settings or sharing.
- **Encrypted tokens.** Google tokens are stored encrypted inside the OAuth grant. Plaid tokens are encrypted with AES-GCM before they reach the database, using a separate key for each purpose.
- **Bank passwords never touch Jarvis.** Sign-in happens on Plaid's and the bank's own pages.
- **Verified webhooks.** The Plaid webhook is public, but nothing happens until its signature, age and body hash check out.
- **Expiring page links.** The spending page needs a signed token that lasts 15 minutes. It travels in the URL fragment, so it never appears in server logs.
- **Limits on what Claude can do.** Deleting an event requires confirmation first, and a test fails if any tool that could send email is added.
- **Nothing sensitive in code or logs.** Secrets live in Cloudflare's secret store, and tokens are never logged.

## Run your own copy

You need Node.js 22 or later, a [Cloudflare account](https://dash.cloudflare.com/sign-up), a Google account and Telegram. The bank tools also need a [Plaid account](https://dashboard.plaid.com/signup).

### 1. Install

```sh
git clone https://github.com/vidyutraj/jarvis.git
cd jarvis
npm install
cp .dev.vars.example .dev.vars
```

`.dev.vars` holds your local secrets and is ignored by git. The next steps fill it in.

### 2. Create a Telegram bot

1. Message [@BotFather](https://t.me/BotFather), send `/newbot` and copy the token into `TELEGRAM_BOT_TOKEN`.
2. Send your new bot any message, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy `message.chat.id` into `TELEGRAM_CHAT_ID`.

### 3. Set up Google sign-in

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project and enable the **Google Calendar API**.
2. Set up the OAuth consent screen (External) with the scopes `calendar.calendarlist.readonly` and `calendar.events`, and add your own email as a test user. You'll publish it after deploying.
3. Create an OAuth client of type **Web application** with these redirect URIs:
    - `http://localhost:8787/callback`
    - `https://voice-assistant.<your-subdomain>.workers.dev/callback`
4. Put the client ID, client secret and your own email in `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `ALLOWED_EMAIL`.

### 4. Set up Plaid (for the bank tools)

1. Copy your client ID and **Sandbox** secret from the [Plaid dashboard](https://dashboard.plaid.com/developers/keys) into `PLAID_CLIENT_ID` and `PLAID_SECRET`.
2. Run `openssl rand -base64 32` and put the result in `JARVIS_SECRET_KEY`.

### 5. Run it locally

```sh
npx wrangler d1 migrations apply jarvis --local
npm run dev
```

In another terminal, run `npx @modelcontextprotocol/inspector@latest`, choose Streamable HTTP and connect to `http://localhost:8787/mcp`. You'll see Jarvis's consent page, then Google sign-in. [The Plaid plan](docs/PLAID_PLAN.md#how-to-test) explains how to test the bank tools with fake accounts.

### 6. Deploy

1. Sign in and create the storage and queue:

    ```sh
    npx wrangler login
    npx wrangler kv namespace create OAUTH_KV
    npx wrangler d1 create jarvis
    npx wrangler queues create jarvis-bank-jobs
    ```

2. In `wrangler.jsonc`, replace the KV and D1 IDs with the ones just printed. Set `MCP_RESOURCE` to `https://voice-assistant.<your-subdomain>.workers.dev/mcp`, and change the calendar names and `TIME_ZONE` to yours.
3. Run `npx wrangler secret put <NAME>` for each of these: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ALLOWED_EMAIL`, `PLAID_CLIENT_ID`, `PLAID_SECRET` (the Production one) and `JARVIS_SECRET_KEY` (generate a new one).
4. Create the tables and deploy:

    ```sh
    npx wrangler d1 migrations apply jarvis --remote
    npm run deploy
    ```

5. Back on Google's consent screen, set the home page to `https://voice-assistant.<your-subdomain>.workers.dev/` and the privacy policy to the same address with `/privacy`, then publish the app. In testing mode, Google ends your sign-in every 7 days. Google shows an "unverified app" warning when you sign in, which is expected for a personal app.
6. In Claude, add a custom connector with your `/mcp` URL. Leave the OAuth client ID and secret empty, then sign in.

## Development

| Command                | What it does                                                    |
| ---------------------- | --------------------------------------------------------------- |
| `npm run dev`          | Runs the server at `http://localhost:8787/mcp`                  |
| `npm test`             | Runs the tests in the Workers runtime, with outside APIs mocked |
| `npm run test:sandbox` | Tests the bank features against Plaid's real Sandbox            |
| `npm run type-check`   | Checks types in `src/` and `test/`                              |
| `npm run lint`         | Runs oxlint                                                     |
| `npm run format`       | Formats every file with oxfmt                                   |
| `npm run deploy`       | Deploys to Cloudflare                                           |

More detail:

- [Project context](docs/PROJECT_CONTEXT.md): constraints, architecture and the reasons behind each decision
- [Plaid plan](docs/PLAID_PLAN.md): scope, maintenance rules and test steps for the bank features
- [CLAUDE.md](CLAUDE.md): the rules coding agents follow in this repo
