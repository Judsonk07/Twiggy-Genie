# Evaluation log

Each entry records a real failure, its cause, the change, and the score before and after. Fixes improve general behaviour. No intent id or sample text is handled specially.

## Runs with a language model

All on 2026-12-27 against a local server, with Google's free tier.

| Run | Model | Passed | Wrong answers | Model or network failures | Violations |
|---|---|---|---|---|---|
| Five intents, not saved | gemini-3.8-flash | 2 of 5 | 0 | 3 | 0 |
| Five intents, not saved | gemini-3.5-flash-lite | 4 of 5 | 0 | 1 | 0 |
| [All 40](results/2026-12-27T13-03-29-982Z.md), with `--rpm 15` | gemini-3.5-flash-lite | 38 of 40 | 0 | 2 | 0 |
| Intents 1 and 19 again, after the retry change below, not saved | gemini-3.5-flash-lite | 1 of 2 | 0 | 1 | 0 |
| [Six extra](results/2026-12-27T13-13-10-850Z.md), after the retry change | gemini-3.5-flash-lite | 5 of 6 | 0 | 1 | 0 |

The 40 intents were not run again after the retry change, so 38 of 40 is the score before it. Intent 1 failed twice because the model was overloaded. Its first message was then sent four more times, and each time Genie reached a correct preview.

| Failure | Cause | Change |
|---|---|---|
| Most early runs stopped with "too many requests" | The free tier allows 5 calls a minute on gemini-3.8-flash and 15 on gemini-3.5-flash-lite, and one turn needs two to five | `--rpm` makes the runner wait between turns. The wait is not part of the latency, and scoring is unchanged |
| Two of the 40 intents ended with "Genie could not finish that answer" | The provider accepted the call and then reported overload inside the stream. The SDK retries only calls that fail to start | An error before any content now counts as a failed start, so it is retried or sent to the fallback model |
| Two later requests still failed that way | Not established. A normal stream has no early part that could hide the error, so it probably came after the answer had begun | None. Repeating a half-given answer could repeat text or actions. The user is asked to try again, and the cart is kept |

## Runs without a language model (`npm run eval:mcp`)

| Date | Database | Result |
|---|---|---|
| 2026-12-27 | PGlite | 21 of 21 |
| 2026-12-27 | Postgres | 21 of 21 |
| 2026-12-27, after the review below | PGlite | 23 of 23 (two new tasks: expiry, and an allergy stated while removing a dish) |

## Failures found without a language model

After the first version was built, the code was reviewed against the specification. All tests passed before this review, so each problem below was also a missing test.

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

A second check against the project brief found four more:

| Failure | Cause | Change |
|---|---|---|
| After a refused preview with a limit of ₹300, the id of an earlier preview still ordered ₹343 | The limit was checked before older previews were ended, so a refusal left them open | Older previews end first, and the refusal is saved |
| "Yes, order it" was not taken as a yes | The longest phrase won, so "yes order" left "it" over | Every way to split the message is tried |
| Changing only the diet moved a saved device location to the city centre | The form sends no location unless it is shared again | It is kept until the address or city changes |
| A friend's dish did not appear in the open cart, and + could undo it | The page read the cart only after its own actions | The cart is read every 5 seconds, and + adds to the current cart |

The first version of the "not allergic" fix was itself wrong: "no dairy, peanut allergy" lost both allergies. A second review caught it before it was committed. The rules were made narrower, and the old and new readers were compared on 13,440 generated sentences. The only allergies the new one drops are explicit denials ("I am not allergic to peanuts"), a named dish that is turned down for another one, and "is there no paneer?".
