# How well the AI understands staff

410 made-up requests to 6 made-up clubs, each with the exact right result. No club gets the assistant's AI before a
model passes. The plan is "How we know it understands people" in `docs/specs/onzio-assistant-chat.md`.

This asks a real model and **costs real money**, so it is run by hand and never by the automatic checks. Those test the
translation, the judge and the money stop, without a key (`lib/assistant/__tests__/chat*.test.ts`).

## The key

Make a workspace in the [Claude Console](https://platform.claude.com/settings/workspaces) for this test alone, give it a
monthly spend limit of $90, and make a key in it. On a Mac, keep it in the Keychain. This asks for it without showing it:

```
security add-generic-password -U -a "$USER" -s onzio-ai-test -w
```

Elsewhere, set `ONZIO_AI_TEST_KEY` for the one command. No other key or sign-in on the computer is ever used.

## Running it

```
npx tsx scripts/assistant-test/run.ts --plan --model opus          # what it can cost at most, asks nothing
npx tsx scripts/assistant-test/run.ts --model haiku --thinking off # the practice cases
npx tsx scripts/assistant-test/run.ts --set kept --model haiku --thinking off
```

| Option | Choices |
| --- | --- |
| `--set` | `practice` (90, the default) or `kept` (320, which decide) |
| `--model` | `haiku`, `sonnet`, `opus` |
| `--thinking` | `off` (Haiku only), `low`, `medium`, `high` |
| `--only` | Part of a case's name, such as `ask` or `clear-04`. Practice only |
| `--report` | Show the scores again. Asks nothing |
| `--wrong` | Also list every case that was not right |

A run that stopped goes on where it was with the same line. Answers and the money count are in
`~/.onzio/assistant-test`. **Don't delete `spent.jsonl` there:** it is how the test knows what it has spent.

The test stops before a call that could bring all runs together over **$90**. That number is in `budget.ts`.

## The rules that keep it fair

1. Write and change the instructions with the practice cases only. They also pick each model's thinking setting.
2. Then each model takes the kept-aside cases **once**, with that setting. The script refuses a second go with other
   instructions, another answer shape or another setting.
3. If no model passes and the instructions change, those cases become practice. Write new ones and raise `KEPT_ROUND` in
   `cases.ts`.
4. An expected result that turns out to be wrong may be corrected, and the run is scored again for free. Say which ones
   in the pull request.
5. Among the models that pass, the one with the most right wins. Within 3 points, the faster one. Price only decides
   between two that are equal on both.

Upper and lower case and a mark at the end don't count in a new title, name, question or choice. Everything else has to
be exact.

## When to test again

The scores hold for exactly what was sent. Test again when any of these change: the model, its thinking setting, the
instructions, the answer shape, or what is sent about the club and how it is written (`club-data.ts`). A unit test
(`chat-test-set.test.ts`) fails when what is sent for a kept-aside case is not what the scores were measured with. The
script itself does not notice a change in `club-data.ts` and would show the old scores. So for that one, raise
`KEPT_ROUND` with new cases as in rule 3, and only update the hash in that test once the new run is in.

## What came out

Round 1, January 2, 2027 (UTC), 320 kept-aside cases, $9.14 with all the practice before it:

| | Right | Needless question | Dangerous mistakes | Half / 95% within | One request |
| --- | --- | --- | --- | --- | --- |
| **Claude Sonnet 5.6, low** | 98.8% | 0.4% | 0 | 1.10 s / 1.80 s | $0.019 |
| Claude Haiku 5.5, low | 95.3% | 0.8% | 5 cases | 0.75 s / 1.96 s | $0.001 |

- **One expected result was corrected after the run,** and Sonnet passes because of it. For "close the tryouts", with one
  tryout form open and one closed, the test wanted a question. Sonnet closed the open one and named the other as already
  closed. Christian accepted that as right too. Before it, Sonnet had 98.4% and one dangerous mistake.
- **Claude Opus 5.6 did not take the kept-aside cases.** It answered 7 practice cases, all right, with half within 2.1
  seconds (7 cases say little about speed). Within 3 points the faster one wins. So with Sonnet passing at 98.8%, Opus could
  only win by being faster, which those 7 cases speak against. Without the correction above, Sonnet would not have passed,
  and this reason would not hold. The run would have cost about $12.
- Haiku was tried with thinking off (79% of the practice cases), low and medium. Sonnet only with low: it had 89 of 90
  right. More thinking was not tried with Sonnet, so nobody knows what it would change.
- No answer used more than 690 of the 2,000 tokens, in practice or here.

Each request is one call, in `lib/assistant/chat/model.ts`, timed from sending it to having the whole answer. Six go at
the same time. If Anthropic is busy, the script waits and asks again, and only the call that got an answer is timed.
