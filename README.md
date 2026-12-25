# Voice agent call test harness

A phone agent can sound right and still do the wrong thing: it says "you are booked"
and books nothing. This project breaks a phone receptionist on purpose and measures
which checks notice: reading the transcript, also checking the tool calls, or also
checking the database after the call.

All calls, callers, businesses and phone numbers are synthetic. No real call is
placed and no audio is used. The results below come from a rule-based agent; a language
model can take its place (see [Language model agent](#language-model-agent)).

## Results

| Evidence | Development faults | Second fault list, not blind | All 16 faults | False alarms |
| --- | --- | --- | --- | --- |
| (a) transcript | 1 of 8 | 3 of 8 | 4 | 0 of 120 calls |
| (b) and tool calls | 6 of 8 | 5 of 8 | 11 | 0 of 120 calls |
| (c) and database | 8 of 8 | 7 of 8 | 15 | 0 of 120 calls |

- Target: (c) catches at least 83% of the second list (10 in 12, so 7 of 8 here), with at
  most 2% false alarms. The result meets it with no fault to spare.
- This was not a blind test. The author knew the second list, and no version history
  shows that it came before the rules. Two of the three transcript rules respond only to
  faults on that list. Without one of them, `stated-hours-are-correct`, the count would
  be 6 of 8, below the target.
- Missed by all layers: `gives-up-at-first-unclear-turn`. The agent takes a message too
  early. No rule forbids that, yet 21 of its 120 calls end in the wrong database state.
- Four faults show only in the database, but three of the four are faults placed in the
  tools. Of the six agent faults on the second list, (b) and (c) both catch five.
- No false alarms is weak evidence. The rules match the fixed wording of this agent, and
  the caller makes at most two word errors, which is as many as the agent tolerates.
- `results/report.md` lists the flagged calls and the violated rules for each fault. The
  run time is in `results/run-time.json`.

## How it works

1. `src/scenarios.ts` generates 30 calls from a seed: book, reschedule, cancel,
   opening hours, emergency, and out-of-scope requests. Some include a full calendar,
   a tool timeout or a tool error.
2. `src/caller.ts` plays each call in four variants: clean, paraphrased, with word
   errors, and `interrupted` (a corrected day, one silent turn or a hang-up).
3. `src/agent.ts` is a deterministic agent driven by `config/agent.json`.
4. `src/tools.ts` runs six tools on a Postgres schema inside the process (PGlite).
   A unique index prevents two active bookings for one staff member at one time. A
   duplicate for the same caller with the second staff member is still possible, which
   is what `retry-books-twice` does.
5. `faults/` holds 16 faults, each one changed setting of the agent or of a tool: 8 for
   developing the checks and 8 in a second list, `held-out.json`.
6. `src/checks.ts` holds 9 rules in three layers. Each layer adds evidence to the one
   before it, and the types prevent a rule from reading evidence of a later layer.
7. `src/runner.ts` runs 17 agents on 120 calls each and builds the report.

The rules see neither the scenario nor the name of the fault. A fault counts as caught
when a layer flags at least one call that the correct agent passes in that layer.

## How to reproduce

Requires Node 22.18 or later. Only the installation needs a network connection.

```
npm ci
npm run typecheck
npm test
npm run demo
```

The demonstration writes `results/`. The same seed gives the same report, byte for byte.

## Language model agent

`src/llm-agent.ts` lets a language model run the receptionist. It works with any server that
offers an OpenAI-compatible `/chat/completions` endpoint with tool calls, hosted or local.
The caller, the tools, the database and the checks stay the same.

```
export LLM_BASE_URL=http://localhost:11434/v1
export LLM_MODEL=<model name>
export LLM_API_KEY=<key>        # only if the server needs one
npm run demo:llm                # 6 calls; add "-- --all" for 30
```

The variables can also stand in a `.env` file, which git ignores. The command prints each
conversation, its tool calls, the violated rules and whether the end state is the expected
one. It does not change `results/`. No measurements with a language model are published here yet.

## Limits

- The measured agent is a rule-based program. The results say nothing about how often a real
  language model makes these errors.
- Telephony, speech recognition and speech synthesis are not covered. Word errors are
  simulated by replacing words in the text.
- The caller and the transcript rules expect fixed sentences. The language model is told to
  use them; if it words a sentence freely, a call can fail for that reason alone.
- The agent, the caller and the rules share one function that reads times from text. An
  error in that function could stay unnoticed.
- One author chose the 16 faults. The rates are not estimates for faults in production.
