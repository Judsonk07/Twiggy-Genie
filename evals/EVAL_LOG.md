# Evaluation log

Each entry records a real failure, its cause, the change, and the score before and after. Fixes improve general behaviour. No intent id or sample text is handled specially.

## Runs with a language model

None yet. The 40 sample intents and the six extra ones need a language model key.

The runner itself was tried with a scripted stand-in model on intents 1, 4 and 5. It passed intent 1 and correctly failed 4 and 5, because the script always orders one dish and never asks a question. That run says nothing about Genie and was not saved as a result.

## Runs without a language model (`npm run eval:mcp`)

| Date | Database | Result |
|---|---|---|
| 2026-12-27 | PGlite | 21 of 21 |
| 2026-12-27 | Postgres | 21 of 21 |
