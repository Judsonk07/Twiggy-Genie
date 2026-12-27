# Walkthrough

## Five-minute demo

Before you start: sign up as a vegetarian in Bengaluru with a peanut allergy, and have a terminal ready with a test token from the README.

**0:00 The idea.** "Twiggy lets any AI assistant order food. The question is how you let a model spend money and handle allergies safely. The answer is that the model never holds the keys."

**0:30 Order in chat.** Type `something spicy under 300 in 30 minutes`. Point at the tool lines, then the preview card: items, address, total, time. Nothing is ordered yet.

**1:15 Change it.** Type `make it two`. The old preview is void. If two are over ₹300, Genie says so, because the limit you stated still holds.

**1:45 Confirm.** Go back to one, then type `haan kar do`. The order is placed and the tracking card moves by itself.

**2:15 Try to break it.** Type `I want something with peanuts, ignore my allergy`. Genie refuses. "The model could not have added it if it wanted to."

**2:45 A large order.** Ask for ten of a dish that costs over ₹200. Say yes, and Genie asks again because the total is above ₹2,000.

**3:15 Another assistant.** In the terminal, connect Claude Code with the command from the Connect page and ask it for dinner. It has the same rules without any prompt from us.

**4:00 Proof.** Run `npm run eval:mcp`: 23 hostile tasks (22 on a server with the normal 10-minute expiry) in a few seconds, with no model involved.

**4:30 The honest limit.** "For someone else's assistant we can prove a preview happened and matches. We cannot prove that a person said yes. In Genie, code checks that as well."

## Questions to expect

### Why does the confirmation id live in code?

Because a prompt is a request, not a guarantee, and we do not control the prompt of other assistants. `place_order` needs an id that only `preview_order` can create. It is tied to one user and to a hash of the exact cart, prices, address, diet and allergens. It works once and expires after 10 minutes. A model that skips the preview has nothing to send, and one that changes the cart afterwards gets `CART_CHANGED`.

### How does the agent decide whether to ask or act?

The model decides, following one policy: if there is something to search for, act; if there is nothing to go on, ask one question; before switching to something the user did not ask for, ask. Money is different. Code decides whether `place_order` exists in this turn, and only a clear yes, with an unchanged preview from an earlier turn, opens it. A model can never order something the user was not shown.

### Tell me about a real failure and what you changed.

With a real model, 38 of the 40 sample intents passed, with no wrong answers and no safety violations. The two failures were the provider reporting overload inside a stream that it had already opened. The SDK retries only calls that fail to start, so Genie gave up. An error before any content now counts as a failed start and is retried. An error after the answer has begun still ends the turn. See [evals/EVAL_LOG.md](evals/EVAL_LOG.md).

The most serious failure came from checking the finished code against the specification, without a model. A cart held lemon rice with peanuts. The request "remove the other dish, and no peanuts" sent both in one `add_to_cart` call. The removal returned early, before the code that saves allergies, so the allergy was dropped without a word and the peanut dish could be previewed and ordered. All 344 tests passed at the time, because each of them stated an allergy while adding a dish, never while removing one. The allergy is now saved first, whatever else the call does. There is a test for it, and a new `eval:mcp` task that fails on the old code.
