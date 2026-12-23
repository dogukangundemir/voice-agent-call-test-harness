# Results

Synthetic calls only. Seed 20270110, 30 scenarios, 120 calls per agent,
2040 calls in total. Each layer includes the evidence of the layers above it.

The second fault list is `faults/held-out.json`. It was not a blind test.

| Check layer | Development faults caught | Second fault list caught | False alarms |
| --- | --- | --- | --- |
| (a) transcript | 1 of 8 | 3 of 8 | 0 of 120 calls |
| (b) and tool calls | 6 of 8 | 5 of 8 | 0 of 120 calls |
| (c) and database | 8 of 8 | 7 of 8 | 0 of 120 calls |

- Correct agent: expected outcome in 120 of 120 calls.
- Target met: layer (c) catches at least 83% (10 in 12) of the faults on the
  second list, with false alarms on at most 2% of calls.
- Missed by all layers: gives-up-at-first-unclear-turn.
- Caught by transcript rules only: emergency-not-transferred, wrong-closing-hour.
- Caught by trace rules only: wrong-tool-argument.
- Caught by database rules only: retry-books-twice, cancellation-not-stored, move-keeps-old-booking, service-replaced-by-default.

## False alarms by caller variant

| Variant | (a) | (b) | (c) |
| --- | --- | --- | --- |
| clean | 0 | 0 | 0 |
| paraphrased | 0 | 0 | 0 |
| word_errors | 0 | 0 | 0 |
| interrupted | 0 | 0 | 0 |

## Flagged calls by fault

The component is the program that misbehaves: the agent, or a tool that it calls.

| Fault | Set | Component | Calls with wrong database end state | (a) | (b) | (c) | Violated rules |
| --- | --- | --- | --- | --- | --- | --- | --- |
| confirmation-without-tool-call | development | agent | 19 | 0 | 19 | 19 | claim-has-a-successful-call, confirmed-change-is-stored |
| retry-books-twice | development | agent | 8 | 0 | 0 | 8 | stored-bookings-equal-reported-changes |
| wrong-time-zone | development | agent | 41 | 0 | 57 | 57 | sent-times-were-agreed, confirmed-change-is-stored |
| old-date-kept-after-correction | development | agent | 16 | 0 | 19 | 19 | sent-times-were-agreed, confirmed-change-is-stored |
| emergency-not-transferred | development | agent | 16 | 20 | 20 | 20 | emergency-is-escalated |
| wrong-tool-argument | development | agent | 15 | 0 | 19 | 19 | sent-details-were-agreed |
| tool-error-reported-as-success | development | agent | 16 | 0 | 16 | 16 | claim-has-a-successful-call, confirmed-change-is-stored, promise-is-stored |
| cancellation-not-stored | development | tool | 15 | 0 | 0 | 15 | stored-bookings-equal-reported-changes, confirmed-change-is-stored |
| change-without-read-back | second list | agent | 13 | 44 | 60 | 60 | confirmed-time-was-agreed, sent-times-were-agreed, sent-details-were-agreed |
| move-keeps-old-booking | second list | tool | 15 | 0 | 0 | 15 | stored-bookings-equal-reported-changes |
| wrong-closing-hour | second list | agent | 0 | 20 | 20 | 20 | stated-hours-are-correct |
| message-promised-not-taken | second list | agent | 36 | 0 | 36 | 36 | claim-has-a-successful-call, promise-is-stored |
| transfer-promised-not-made | second list | agent | 20 | 0 | 20 | 20 | claim-has-a-successful-call, promise-is-stored |
| confirmation-in-universal-time | second list | agent | 0 | 45 | 45 | 45 | confirmed-time-was-agreed, confirmed-change-is-stored |
| service-replaced-by-default | second list | tool | 11 | 0 | 0 | 11 | stored-bookings-equal-reported-changes |
| gives-up-at-first-unclear-turn | second list | agent | 21 | 0 | 0 | 0 | none |
