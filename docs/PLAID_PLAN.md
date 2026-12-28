# Plaid plan: bank transactions in Jarvis

The working record for the bank features. Codes such as TXN-001 are rule IDs from Plaid's build guidance.

## Goal

"I want to build a PFM app using the Plaid Build Kit … pull my full transaction history, up to 2 years, then keep it updated with /transactions/sync … give me a basic page that shows spending by category and month."

Built as a feature of Jarvis rather than a separate app, at the owner's request. (workflow_id: wf_628a303ad81dcc1b)

## Scope

- **Transactions only** in Link `products` (SELECT-001, CONV-001), covering a checking account and a credit card. Nothing else is in `products`, so credit cards aren't excluded (TXN-021).
- **Two years of history:** `transactions.days_requested: 730`, set at first Link because it can't be raised later (TXN-009).
- **No liabilities or investments** (SELECT-005). Adding Liabilities later means one update-mode re-consent (CONV-011).
- **No Recurring Transactions** (TXN-016). It's a paid add-on, and the first candidate if subscriptions are wanted.
- **No Balance product** (BAL-001). Balances come from `/accounts/get`, cached after each sync.
- **Hosted Link** on Cloudflare Workers: no frontend to host, and Plaid hosts the bank's OAuth step (OAUTH-007). Requests use plain `fetch`, because Plaid's Node SDK depends on axios.
- **US only, one user.** `client_user_id` is the owner's Google `sub`.
- **Environment** comes from `PLAID_ENV`: Sandbox locally, Production when deployed (GUIDE-004).

## Human tasks

| Task                                                        | State                                                                                                                                                                                                     |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sandbox keys in `.dev.vars`, added by the owner (GUIDE-021) | verified: Sandbox requests succeed                                                                                                                                                                        |
| Production secrets set with `wrangler secret put`           | reported_done: production connections work                                                                                                                                                                |
| Production access, with Transactions enabled                | verified in the Plaid dashboard, 2026-12-27                                                                                                                                                               |
| Company profile, latest Plaid MSA and Link customization    | verified 2026-12-27: the default customization exists, and production connections that need the MSA work. If a bank is ever missing from Link without an error, check here first (OAUTH-008, PITFALL-002) |
| Bank sign-in through Hosted Link                            | reported_done by the owner                                                                                                                                                                                |
| Redirect URI                                                | not_applicable: Hosted Link handles the OAuth redirect, tested with Platypus OAuth Bank                                                                                                                   |
| Dashboard webhooks                                          | not_applicable: the webhook URL is set on each Link token (TASK-003)                                                                                                                                      |

The Free Trial allows 10 connections, and linking the same bank again uses another one. That's why the connect tool refuses duplicates (ITEM-001, ITEM-011).

## Decisions

- **Owner:** store data in D1; keep secrets in `.dev.vars` and `wrangler secret put`, not `.env`; deliver bank links and spending-page links through Telegram, never by voice.
- **Routes:** `POST /plaid/webhook` is public but verifies Plaid's signature first (WEBHOOK-003, WEBHOOK-004). `GET /spending` is an empty page whose data needs a signed token.
- **Paged sync.** Each queue job stages one page. The staged changes and the cursor are applied in one atomic D1 write once `has_more` is false. That gives the same guarantee as TXN-002 without holding every page in memory.
- **Page size is 250, not the maximum of 500** (TXN-011), to fit the free plan's CPU limit.
- **Categories** are pinned to `personal_finance_category` v2 (TXN-006). Transfers, loan and card payments and income aren't spending, so a card payment isn't counted twice.
- **"History imported"** needs both a complete status and at least one stored transaction, because Plaid can report `HISTORICAL_UPDATE_COMPLETE` on an empty sync.
- **A Hosted Link session is finished** once it has `finished_at`, any `item_add_results` or an exit record.

## Maintenance

This integration is maintained with the Plaid MCP, and this file is its durable state. Before changing any code that touches Plaid, consult `build_guidance`. After the change, re-run `build_check_acceptance` before reporting it as working. The acceptance result below applies only to the code as it was checked, and later changes invalidate it.

## Latest acceptance result

Round 4 (2026-12-27, code cleanup with no behaviour change): **pass** on all 15 checks. 178 of 178 unit tests and 6 of 6 Sandbox tests passed on the final, formatted code.

- First persona (`user_transactions_dynamic`): 316 transactions in 15 categories, all with raw bank text and subcategories. All 7 accounts had balances. "Spending for December 2026: $8,454 total."
- Second persona (`user_good`): 16 transactions in 9 categories. "Spending for December 2026: $1,696 total."
- Not applicable: the redirect URI check, because Hosted Link handles the bank's OAuth step.

## How to test

### Setup (once)

1. Fill in `.dev.vars` as described in the README. Never paste keys into a chat.
2. `npx wrangler d1 migrations apply jarvis --local`
3. `npm run dev`, then open MCP Inspector, choose Streamable HTTP, connect to `http://localhost:8787/mcp` and sign in.

### Automated

- `npm run test:sandbox` runs two personas, a duplicate connection and a reconnect against Plaid's Sandbox.
- `npm run test:hosted-link` sends a Sandbox link to Telegram and waits for you to finish it.

### Connect a bank (Sandbox)

1. Call `jarvis_connect_bank` with `mode: "new"`. Expect a spoken confirmation and a Telegram link.
2. Open the link, pick First Platypus Bank and sign in with `user_transactions_dynamic` and any password (or `user_good` / `pass_good`). Repeat with Platypus OAuth Bank (`ins_127287`) to check OAuth.
3. Plaid can't reach a local webhook, so run the hourly check: `curl "http://localhost:8787/cdn-cgi/handler/scheduled?cron=0+*+*+*+*"`. Expect "Bank connected" on Telegram, then "Bank history imported" once the queue jobs finish.

### Spending

1. `jarvis_spending` with no arguments gives this month's total and top categories.
2. `jarvis_spending_page` sends a Telegram link. Open it within 15 minutes to see a table and monthly bars. After that, it says the link has expired.

### Reconnect

1. Call `/sandbox/item/reset_login` for a Sandbox Item, then trigger a sync with the daily cron URL (`cron=30+11+*+*+*`). Expect a "needs you to sign in again" message on Telegram.
2. Call `jarvis_connect_bank` with `mode: "reconnect"` and `bank: "Platypus"`, sign in again, then run the hourly check. Expect a "reconnected" message.
