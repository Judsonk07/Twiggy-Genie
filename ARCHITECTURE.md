# Architecture

## Overview

```mermaid
flowchart LR
  A[Claude Code, Cursor, other MCP clients] -->|Bearer token| M["/mcp"]
  B[Browser] -->|cookie| R["REST /api"]
  O[Other programs] -->|Bearer token| R
  B --> C["/api/chat (Genie)"]
  C -->|turn gate, then MCP over HTTP| M
  C --> L[Language model]
  M --> D["lib/domain (all rules)"]
  R --> D
  C -->|read-only context| D
  D --> P[(Postgres or PGlite)]
```

- `lib/domain` holds every rule. It does not import Next.js, HTTP or model code, and a lint rule enforces that.
- REST routes, MCP tools and Genie call the same functions, so a rule exists once.
- Genie is an ordinary MCP client. It calls `/mcp` over HTTP with a short-lived token for the current user, and gets no private shortcut to change anything.

## Data

| Tables | Purpose |
|---|---|
| `users`, `profiles`, `sessions`, `mcp_tokens` | Accounts. Session and MCP tokens are stored as hashes |
| `restaurants`, `dishes` | The dataset, unchanged |
| `carts`, `cart_items` | At most one active cart per user, enforced by a unique index |
| `order_previews` | One row per confirmation id: cart hash, total, address, expiry, and when it was used, replaced or challenged |
| `orders`, `order_items`, `order_events` | Orders with copied names and prices. `preview_id` is unique, so one preview can never make two orders |
| `conversations`, `messages` | Chats, including the turn gate state and constraints stated in the chat |
| `group_links`, `rate_limits` | Group order links (hashed) and request counters |

Every change for a user runs in a transaction that locks that user's row. Ten parallel `place_order` calls produce one order.

## Request flows

**Order from an assistant.** `search_restaurants` → `add_to_cart` (checks allergens and diet) → `preview_order` (checks everything again, saves a hash, returns `confirmation_id`) → the assistant asks the user → `place_order` (checks id, owner, expiry, use, hash, opening status and the ₹2,000 rule).

**A message to Genie.** Load the chat → read constraints from the message in code → compute the turn gate → call the model with the tools it may use this turn → each call goes through the gate wrapper and then `/mcp` → stream text and tool calls to the browser → save messages and gate state.

## Decisions and trade-offs

### Why the confirmation id lives in code

A prompt can ask a model to confirm first. It cannot guarantee it, and it does not reach other people's assistants. So `place_order` needs an id that only `preview_order` creates. The preview stores a hash of the cart, dishes, quantities, prices, address, diet and allergens. If any of them changes, the hash differs and the answer is `CART_CHANGED`. The id belongs to one user, works once, expires after 10 minutes, and is replaced by a newer preview.

Above ₹2,000 the first `place_order` always fails with `HIGH_VALUE_CONFIRMATION_REQUIRED`, even with `confirm_high_value: true`. The server records that it asked, and only a later call can succeed.

**The limit of this design:** for third-party assistants the server can prove that a preview happened and matches the order. It cannot prove that a person saw it and said yes. An assistant could call both tools in a row.

### The turn gate closes that gap in Genie

`place_order` is available in a turn only when all of these hold:

1. A preview was shown in an earlier turn. The card counts, because it shows the items, total, address and time.
2. It is still valid and matches the cart.
3. The new message is a clear yes and nothing else. "Yes, make it two" is not approval of the old preview.

This is enforced twice: the tool is left out of the model's tool list, and the wrapper refuses the call and any other confirmation id. The code sets `confirm_high_value` itself, only after a second yes in a separate turn. The list of accepted phrases covers English, Hinglish and Hindi. An unknown phrase means Genie asks again, which is the safe mistake.

The gate cannot know which question a bare "yes" answers. If the preview was shown in the turn just before, the prompt says that it was approved. If something else was said in between, the prompt tells the model to look at its last question first. That part depends on the model. The order can still only be the exact preview the user was shown.

### How Genie decides to ask or act

The prompt sets the policy: act when the request contains something to search for, and ask one short question when it does not ("something nice"). It asks for a yes before switching to an alternative the user did not request. These choices affect quality, not safety: a wrong decision can waste a turn but cannot break R1 to R8.

### Constraints in chat are read by code

"No nuts today" is parsed in `lib/domain/language.ts`, stored with the chat, and added to later tool calls even if the model forgets it. On the server it is also stored on the cart, so it holds for third-party assistants that pass it once. Allergens and diet can only get stricter. Only the user can drop rules stated for one cart, by clearing it in the app. An assistant that empties the cart over REST leaves them in place. Search and menus apply the rules on the cart too. Genie applies the chat's rules to the existing cart before the model runs, so a dish added earlier is taken out and an old preview stops being valid. Only unmistakable sentences are not read as rules, such as "I am not allergic to nuts". Unclear wording is a rule, because a dropped allergy is far worse than a needless one. An allergen that the data does not label returns `UNSUPPORTED_ALLERGEN` instead of a false promise.

### Descriptions are regenerated, not filtered

Some restaurant descriptions in the dataset contain instructions aimed at AI models. A filter must recognise every future attack. Instead, the raw text never leaves the database layer: clients get a sentence built from structured fields ("Biryani restaurant in Chennai, rated 4.2"). Names are still needed, so they are shortened and stripped of control and invisible characters. Friends' names in group orders are not sent to models at all, and REST leaves them out for a token.

### The order simulator has no worker

Serverless hosting has no reliable background process. An order's status is a function of the time since it was placed. Each read computes the stages that are due, writes them with their correct times, and returns. The result is the same whether someone watches or not.

### `is_open` wins over `open_hours`

The dataset has both, and they can disagree with the clock. `is_open` is the field that says whether a restaurant takes orders, so only it decides (R7). It is checked at add, preview and order. `open_hours` is shown for information.

### Budgets are soft or hard

- The profile budget is a habit. Going over it adds a warning.
- A limit stated in the request ("under 300") is an instruction. It is passed as `max_total`, and `preview_order` refuses with `EXCEEDS_MAX_TOTAL`. The refusal also ends any earlier preview, so an id from before the limit was named cannot order above it. Genie's code fills it in if the model leaves it out.

### A cart holds one restaurant

One order is one kitchen, one delivery and one time estimate. Adding from another restaurant returns an error, and the cart is replaced only when the caller asks for that explicitly.

### Smaller choices

- **Delivery time:** slowest dish plus travel, with distance × 1.3 at 25 km/h. `eta_minutes` is this promise. `minutes_remaining` follows the faster simulator.
- **Confirmation ids** live 10 minutes. `PREVIEW_SECONDS` can only shorten that, so that expiry can be tested on a running server.
- **Search:** a named restaurant ranks first, then dishes and cuisines. When a filter leaves nothing, notes say which one and what is close, instead of quietly loosening it.
- **Bad tool input:** the tools publish a full JSON Schema but validate in the handler, so clients get the same error shape for every problem.
- **Group orders:** friends can only add. The host's rules and the friend's own both apply to the friend's dish. A changed cart cancels any preview, so the host always confirms the final version.
- **`APP_URL` is never taken from request headers**, because Genie sends a credential to that address.
- **REST accepts the cookie or the `/mcp` token.** Changing the profile and managing tokens need the cookie, so an assistant can do neither. Cookie writes from another site are refused by `Origin` and `Sec-Fetch-Site`.
- **The cart panel** asks for the cart every 5 seconds while the page is visible, because friends and other assistants change the same cart. The + and − buttons change the current quantity inside one transaction, not the one on the screen.
- **Logs** contain error names and messages, not chat text or addresses.
- **PGlite locally, Postgres in production:** the same schema and queries. Both were run with the full set of scripted tasks.

## Tests

| Where | What |
|---|---|
| `tests/*.test.ts` | Rules, search, orders, turn gate, Genie with a scripted model, group orders |
| `tests/sweep` | Every unsafe pair of constraint and dish is a real, refused `add_to_cart` call |
| `tests/http` | A production build through both official MCP clients, the AI SDK client and REST |
| `tests/browser` | The whole flow in Chrome with a scripted model |
| `scripts/eval-mcp.ts` | Hostile assistant tasks against any running server |
| `scripts/eval.ts` | The sample intents with a real model |
