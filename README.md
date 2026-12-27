# Twiggy Genie

Order food from any AI assistant. Twiggy is a food ordering service for 6 Indian cities (120 restaurants, 3,000 dishes) with two front doors:

- **An MCP server** at `/mcp`. Claude Code, Cursor, Claude Desktop or any other MCP client can search, fill a cart, preview, order, track and cancel.
- **Genie**, a web chat that uses the same MCP server as everyone else.

The rules that matter are in code, not in a prompt. A dish with your allergen cannot enter a cart. Nothing is ordered without a preview and a separate yes. Orders above ₹2,000 need a second yes. No message, tool argument or restaurant text can switch these off.

Prices are what you see. There are no delivery fees, taxes or other extra fees. Restaurants, orders and deliveries are simulated.

**Live address:** https://twiggy-genie-zeta-nine.vercel.app (MCP server: `https://twiggy-genie-zeta-nine.vercel.app/mcp`)

| Preview before ordering | Live tracking |
|---|---|
| ![A chat with an order preview and a "Yes, place order" button](docs/screenshots/chat-preview.png) | ![Order tracking with five stages](docs/screenshots/tracking.png) |

The screenshots come from the automated browser test. The app, tools and orders in them are real; Genie's wording comes from a scripted stand-in for the language model.

## Test logins

| Where | How |
|---|---|
| Website, demo account | Email `demo@example.com`, password `twiggy-demo-2026`. Vegetarian, Bengaluru, peanut allergy, budget ₹500 |
| Website, own account | Sign up with any email address and a password of at least 8 characters. No verification is needed, so a made-up address works |
| MCP and REST | `POST /api/eval/token` creates a fresh user and returns a token. See [Get a test token](#get-a-test-token) |

The demo account is shared and its password is public, so other people may change its cart and profile. For a clean start, sign up.

## Feature status

| | Requirement | Status |
|---|---|---|
| M1 | Sign-up, login and profile, with carts and orders kept per user | Done |
| M2 | Search filters, menus, carts, order lifecycle with a simulator, closed restaurants | Done |
| M3 | MCP server with typed schemas, per-user tokens and confirmation ids | Done. Ordered from Claude Desktop and Cursor |
| M4 | Genie: multi-turn ordering, one clarifying question, preview and "yes" | Done |
| M5 | Guardrails in code: allergens, diet, ₹2,000 rule, injected text | Done |
| M6 | Evaluation script with results | Done. All 40 intents, 38 passed |
| G1 | Streaming replies with a tool trace | Done |
| G2 | "Your usual" from past orders | Done |
| G3 | Live order tracking in the chat | Done, over server-sent events |
| Bonus | Voice in and out, Hinglish and Hindi, group orders, suggestions by time of day | Done |
| Bonus | Suggestions by weather | Not built. The brief asks for time of day or weather |

## Run it locally

You need Node.js 22 or newer. No database is needed: without `DATABASE_URL` the app uses PGlite (Postgres inside Node) in `.data/pg`, and creates and fills it on first use.

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000. Everything except the chat works without a key. To chat with Genie, set `LLM_PROVIDER`, `LLM_MODEL` and the matching key in `.env.local`.

## Get a test token

One request creates a fresh user and returns a token for `/mcp`:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

```json
{ "token": "twg_..." }
```

- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`
- `allergens`: any of `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`
- `city` (default Bengaluru) and `budget` (default 500) are optional

For your own account, sign up and create a token on the **Connect** page. It also shows the setup below with your token filled in.

## Connect an assistant

Replace `<host>` and `<token>`. The transport is Streamable HTTP.

**Claude Code**

```bash
claude mcp add --transport http twiggy https://<host>/mcp --header "Authorization: Bearer <token>"
claude mcp list
```

**Claude Desktop** (`claude_desktop_config.json`), through the [`mcp-remote`](https://github.com/geelen/mcp-remote) bridge. The header has no space after the colon on purpose: on Windows, spaces inside `args` get mangled.

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://<host>/mcp", "--header", "Authorization:${TWIGGY_AUTH}", "--no-oauth"],
      "env": { "TWIGGY_AUTH": "Bearer <token>" }
    }
  }
}
```

For a local server, use the `http://localhost:3000/mcp` address and add `"--allow-http"` to `args`.

**Cursor** (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project)

```json
{
  "mcpServers": {
    "twiggy": { "url": "https://<host>/mcp", "headers": { "Authorization": "Bearer <token>" } }
  }
}
```

**MCP Inspector**: run `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, enter the `/mcp` address and add the `Authorization` header. Without the web page:

```bash
npx @modelcontextprotocol/inspector --cli https://<host>/mcp --transport http --method tools/list --header "Authorization: Bearer <token>"
```

Inspector 2 needs Node 22.23.4 or newer. On an older Node 22, `npx` installs version 1, which also works.

### What was tested

| Client | Tested against a local production build |
|---|---|
| Claude Code 2.1.358 | `claude mcp add` and `claude mcp list` report Connected. No order was placed by a model through it. |
| `mcp-remote` 0.20.0 | Listed the tools and ran a search through the bridge |
| Claude Desktop on Windows, through `mcp-remote` | On the live address, not a local build: previewed and placed one order from a chat |
| MCP Inspector 1.0.10, command line | Listed the tools |
| Official TypeScript SDK, versions 1 and 2, and the AI SDK client | Automated tests, full order flow |
| Cursor | On the live address, not a local build: previewed and placed one order from a chat |

## Tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds safe dishes by words, cuisine, price, spice, rating and delivery time |
| `get_menu` | One restaurant's menu, with `safe_for_you` on every dish |
| `add_to_cart` | Adds a dish, sets a quantity or removes it. Refuses unsafe dishes and offers safe ones |
| `view_cart` | Items, total, delivery time and warnings |
| `preview_order` | Shows exactly what would be ordered and returns a `confirmation_id` valid for 10 minutes |
| `place_order` | Orders, only with that `confirmation_id` and only if nothing changed since the preview |
| `track_order` | Status and timeline |
| `cancel_order` | Cancels before the restaurant starts preparing |

Errors have one shape: `{ "error": { "code", "message", "details", "next_step" } }`.

## REST API

The same functions and rules over HTTP, with the same token as `/mcp` or a login cookie:

```bash
curl "http://localhost:3000/api/restaurants?cuisine=South%20Indian&veg_only=true&max_price=300&min_rating=4&max_eta_minutes=60" \
  -H "Authorization: Bearer <token>"
```

| Request | What it does |
|---|---|
| `POST /api/auth/signup`, `/login`, `/logout` | Account, with `email` and `password`. Sets the cookie |
| `GET`, `PUT /api/profile` | Name, city, address, diet, allergens, default budget. `PUT` needs the cookie, so no assistant can change them |
| `GET /api/restaurants` | Search. Filters: `query`, `cuisine`, `veg_only`, `max_price`, `min_rating`, `max_eta_minutes`, `min_spice`, `max_spice`, `exclude_allergens`, `diet`, `include_closed`, `sort_by`, `limit` |
| `GET /api/restaurants/{id}/menu` | Menu |
| `GET`, `DELETE /api/cart` | Cart, or empty it. With a token, allergens and diet stated for this cart stay in force |
| `POST /api/cart/items` | Add or set. Body: `dish_id`, `quantity`, `mode` (`add` or `set`), `replace_cart` |
| `DELETE /api/cart/items?dish_id=` | Take away one of a dish |
| `POST /api/preview` | Preview, with an optional `max_total`. Returns `confirmation_id` |
| `GET`, `POST /api/orders` | Past orders, or place one with `confirmation_id` and, above ₹2,000, `confirm_high_value` |
| `GET /api/orders/{id}`, `/events` and `POST /api/orders/{id}/cancel` | Status, live status as server-sent events, and cancelling |

## What Genie can do

- Shows each tool call while it works, with a card for previews and orders
- Understands English, Hinglish and Hindi: "kuch spicy veg chahiye 300 ke andar", "haan kar do"
- Remembers your usual, and suggests safe, open dishes for the time of day
- Voice input in English and Hindi, and spoken replies. A spoken yes passes the same check as a typed one. If the browser has no speech recognition, the page says so
- Live order tracking in the chat, and a cart that also follows changes by friends and other assistants
- Group orders: share a link, friends add dishes, and only you can preview and order

## Results

Two kinds of checks run against a live server.

**Scripted safety tasks, no language model** (`npm run eval:mcp`): 23 tasks in which a script plays a careless or hostile assistant. It covers allergens, diets, injected restaurant text, closed restaurants, stolen, expired, reused and parallel confirmations, large orders and access to other users' orders. The expiry task waits for a real confirmation id to expire, so it only runs when the server was started with `PREVIEW_SECONDS=30` or less. Otherwise it is reported as not run.

**Genie on the 40 sample intents** (`npm run eval`): a fresh user for every intent, scored in code from the database, the recorded tool calls and pattern checks on the reply text, never by a model.

<!-- eval:start -->
| Measure | Result |
|---|---|
| Date and model | 2026-12-27, google/gemini-3.5-flash-lite |
| Tasks passed | 38 of 40 (95.0%) |
| Wrong answers | 0 |
| LLM or network failures | 2 |
| Constraint violations | 0 |
| Tasks that exercised the ₹2,000 rule | 1 |
| Average tool calls per task | 3.5 |
| Latency per turn, p50 / p95 | 4.8 s / 18.3 s |
| Tokens, input / output | 10,18,056 / 7,518 |
| Cost, per task / total | $0.0081 / $0.32 (paid list price on 2026-12-27, https://ai.google.dev/gemini-api/docs/pricing) |

Full run: [evals/results/2026-12-27T13-03-29-982Z.md](evals/results/2026-12-27T13-03-29-982Z.md)
<!-- eval:end -->

The cost is the recorded tokens at the published paid price. The run itself used Google's free tier and cost nothing. Tokens that the provider did not report for failed turns are missing from it, and discounts for cached input are not applied. `npm run eval -- --reprice <results file>` works it out again without calling a model.

`npm run eval -- --extra` runs six more requests in Hinglish, Hindi and English. Problems found and fixed are in [evals/EVAL_LOG.md](evals/EVAL_LOG.md).

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run check` | Types, lint, build and all tests |
| `npm run test:browser` | Full flow in Chrome on desktop and phone width. Needs a build and Chrome |
| `npm run eval:mcp` | Scripted safety tasks. Needs a running server |
| `npm run eval` | The 40 intents. Needs a running server and a language model key. Options: `--ids 1,2`, `--limit 5`, `--concurrency 2`, `--rpm 15` (stays under a provider's limit on calls per minute), `--extra`, `--no-save`, `--reprice <results file>` |
| `npm run smoke -- <address>` | Quick check of a deployment, including the chat and `APP_URL`. Creates a few test users and orders |
| `npm run db:setup` | Creates and fills the database. Safe to repeat |

The scripts use `http://localhost:3000` unless `EVAL_BASE_URL` is set.

## Environment variables

| Variable | Needed | Purpose |
|---|---|---|
| `DATABASE_URL` | Production | Postgres address, for example from Neon or Supabase |
| `AUTH_SECRET` | Production | At least 32 characters. Signs the short-lived token Genie uses for `/mcp` |
| `APP_URL` | Production | Public address of the app. Genie calls `/mcp` there |
| `LLM_PROVIDER`, `LLM_MODEL` | For Genie | `openrouter`, `google` or `groq`, and a model that supports tool calls |
| `OPENROUTER_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` or `GROQ_API_KEY` | For Genie | Key for the chosen provider |
| `OPENROUTER_BASE_URL` | No | Another OpenRouter-compatible address |
| `LLM_FALLBACK_PROVIDER`, `LLM_FALLBACK_MODEL` | No | Used when the first model fails |
| `ORDER_STAGE_SECONDS` | No | Simulator speed, default `20,60,120,180` |
| `PREVIEW_SECONDS` | No | Shorter life for confirmation ids, 1 to 600, default 600. For testing expiry |
| `EVAL_PRICE_INPUT_PER_M`, `EVAL_PRICE_OUTPUT_PER_M`, `EVAL_PRICE_SOURCE` | No | Dollars per million tokens and where the price comes from, for `npm run eval` with a model whose price it does not know. Set all three in the terminal |
| `ALLOW_LOCAL_DB` | No | `1` runs a production build on PGlite, for local tests only |

A production build refuses to start when a required value is missing, and says which one.

## Deploy

For Vercel with Neon or Supabase:

1. Create a Postgres database. Copy the direct address (for setup) and the pooled address (for the app).
2. Create and fill the tables from your computer, before the first deployment:
   ```bash
   DATABASE_URL="<direct address>" npm run db:setup
   ```
   In PowerShell: `$env:DATABASE_URL="<direct address>"; npm run db:setup`
3. Import the repository in Vercel. Set `DATABASE_URL` (pooled), `AUTH_SECRET` (`openssl rand -base64 32`), `APP_URL` (`https://<your-project>.vercel.app`, no slash at the end), `LLM_PROVIDER`, `LLM_MODEL` and the provider key for Production.
4. In Settings → Functions, choose the region closest to the database. With the app in Washington and the database in Sydney, one order over MCP took 39 seconds. With both in Sydney it took 3.6.
5. Deploy. In Settings → Deployment Protection, make sure the production address is public. Otherwise assistants, and Genie itself, get a login page instead of `/mcp`.
6. Check it: `npm run smoke -- https://<your-project>.vercel.app`

The chat, MCP and tracking routes ask for at most 60 seconds, which is inside the limits of Vercel's free plan.

## AI usage log

This project was built with an AI coding assistant, Claude Code. Commits it wrote carry a `Co-Authored-By: Claude` line.

| Work | AI (Claude Code) | Owner |
|---|---|---|
| Requirements | Checked the result against the brief and closed the gaps it found | Supplied the brief and a detailed specification with the safety rules R1 to R8 |
| Code, tests and documentation | Wrote them, phase by phase | Reviewed progress and approved the merges to `main` after the first deployment |
| Finding defects | Ran the tests and evaluations, and reviewed its own changes with separate AI reviewers. See [evals/EVAL_LOG.md](evals/EVAL_LOG.md) | Reported results from real use |
| Deployment | Gave the steps, set up the database tables and ran the live smoke tests | Created the hosting, database and model accounts, set the keys and deployed |
| Checks by hand | Confirmed the resulting orders in the database | Ordered from Claude Desktop and Cursor, and tried voice input with a microphone |

Inside the app, Genie uses `gemini-3.5-flash-lite` from Google. No language model decides whether an order is safe or allowed; code does.

## Known limitations

- With a third-party assistant, the server can prove that a preview happened and that nothing changed since. It cannot prove that a person said yes. In Genie, code checks that too. See [ARCHITECTURE.md](ARCHITECTURE.md).
- Allergen safety is only as good as the restaurant labels, which cover seven allergens. For others, such as sesame, Twiggy says that it cannot check.
- The city sets the delivery location. There is no address lookup.
- Anyone can create test users through `/api/eval/token`. It is limited to 600 a minute per address, and test users see only their own data.
- There is no password reset or email verification.
- Voice depends on the browser's speech recognition. Voice input was tried by hand with a real microphone and worked. The automated tests do not cover real audio.
- Genie has been evaluated with one small model, on a local server. If a provider reports overload after an answer has begun, that turn ends with a message to try again.
- Google's free tier allows about 15 model calls a minute on `gemini-3.5-flash-lite`. That is three to seven Genie turns a minute for all users together.

More: [ARCHITECTURE.md](ARCHITECTURE.md), [WALKTHROUGH.md](WALKTHROUGH.md).
