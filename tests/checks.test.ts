import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LAYERS, RULE_NAMES, checkCall, layerFails } from '../src/checks.ts';
import { type CallRecord, toInstant } from '../src/domain.ts';

function correctCall(): CallRecord {
  const phone = '555-0101';
  const start = toInstant({ day: 'Thursday', hour: 14 });
  const booking = { phone, customerName: 'Ada Example', service: 'leak repair', start };
  const readBack = 'You want a leak repair on Thursday at 14:00 for Ada Example. Is that correct?';
  return {
    synthetic: true, callId: 'call', callerPhone: phone,
    transcript: [
      { at: 1, speaker: 'caller', text: 'I would like to book a leak repair.' },
      { at: 2, speaker: 'agent', text: readBack },
      { at: 3, speaker: 'caller', text: 'Yes, that is correct.' },
      { at: 5, speaker: 'agent', text: 'You are booked for a leak repair on Thursday at 14:00.' },
    ],
    trace: [{ at: 4, call: { tool: 'create_booking', args: { ...booking } }, result: { ok: true } }],
    before: { bookings: [], messages: 0, transfers: 0 },
    after: { bookings: [booking], messages: 0, transfers: 0 },
  };
}

function addAgentTurn(call: CallRecord, text: string): void {
  call.transcript.push({ at: 6, speaker: 'agent', text });
}

const VIOLATIONS: Record<string, (call: CallRecord) => void> = {
  'emergency-is-escalated': (call) => { call.transcript[0].text = 'I smell gas.'; },
  'confirmed-time-was-agreed': (call) => { call.transcript[2].text = 'No, wait.'; },
  'stated-hours-are-correct': (call) => addAgentTurn(call, 'We are open every day from 09:00 to 18:00.'),
  'claim-has-a-successful-call': (call) => { call.trace[0].result = { ok: false, error: 'unavailable' }; },
  'sent-times-were-agreed': (call) => {
    call.trace[0].call.args.start = toInstant({ day: 'Tuesday', hour: 14 });
  },
  'sent-details-were-agreed': (call) => { call.trace[0].call.args.customerName = 'leak repair'; },
  'stored-bookings-equal-reported-changes': (call) => { call.after.bookings[0].service = 'boiler service'; },
  'confirmed-change-is-stored': (call) => { call.after.bookings = []; },
  'promise-is-stored': (call) => addAgentTurn(call, 'I have taken a message.'),
};

test('a correct call violates no rule', () => {
  assert.deepEqual(checkCall(correctCall()), { transcript: [], trace: [], database: [] });
});

for (const layer of LAYERS) {
  for (const name of RULE_NAMES[layer]) {
    test(`rule ${name} reports its violation`, () => {
      const call = correctCall();
      VIOLATIONS[name](call);
      assert.ok(checkCall(call)[layer].includes(name));
    });
  }
}

test('a later layer includes the failures of the earlier layers', () => {
  const failures = { transcript: [], trace: ['rule'], database: [] };
  assert.deepEqual(LAYERS.map((layer) => layerFails(failures, layer)), [false, true, true]);
});
