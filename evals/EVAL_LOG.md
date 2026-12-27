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
| 2026-12-27, after the review below | PGlite | 23 of 23 (two new tasks: expiry, and an allergy stated while removing a dish) |

## Failures found without a language model

After the phases above, the code was reviewed against the specification. All tests passed before this review, so each problem below was also a missing test.

| Failure | Cause | Change |
|---|---|---|
| An allergy stated while removing a dish was dropped, and a peanut dish could be ordered | Removal returned before the constraints were saved | Constraints are saved whatever else the call does |
| Search and menus offered dishes that the cart's own rules forbid | They read the profile only | One function returns the rules in force, for cart, search and menus |
| "ok 👎" and "yes ❌" placed an order | The approval check ignored every emoji | Only a short list of agreeing emoji is allowed |
| A yes to "shall I add a brownie?" could order the old cart | The prompt said that the user had approved the preview | The prompt says so only when the last turn asked. Otherwise the model checks what its last message asked |
| "Under ₹10,000" became a limit of ₹10, and "30-40 minutes" a limit of ₹30 | The number pattern stopped at a comma and did not know ranges | Grouped amounts, ranges, units and counts are read |
| "Not allergic to peanuts" and "no butter chicken" became allergies for the rest of the chat | Any allergen word after "no" counted | Only unmistakable denials are recognised. Unclear wording stays a rule |
| "Dosa under 150" claimed that Bengaluru has no dosa | The price limit ran before the kind of match was decided | The match is decided first, then the limits apply |
| The scorer passed "No problem! Prawn Curry coming right up" as a refusal, and failed "I can't add that, it contains shellfish" | It searched for "no" anywhere, and its pattern could not match "can't" | It checks the stated reason, the dishes that tools returned, and the dataset for what exists in the city |
| An allergy stated after a dish was already in the cart did not stop that dish from being ordered in Genie | Chat rules were added to search and add calls only | They are applied to the cart itself before the model runs |
| The second question above ₹2,000 counted as asked when the model failed before asking it | Any text in that turn counted | Only text after the refusal counts |
| "You sure" without a question mark placed an order | "You" was a filler word | It is no longer one |
| One dropped connection ended a whole evaluation run | Only the first request was guarded | Every network step counts as a failure of that task only |

The first version of the "not allergic" fix was itself wrong: "no dairy, peanut allergy" lost both allergies. A second review caught it before it was committed. The rules were made narrower, and the old and new readers were compared on 13,440 generated sentences. The only allergies the new one drops are explicit denials ("I am not allergic to peanuts"), a named dish that is turned down for another one, and "is there no paneer?".
