import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Caller } from '../src/caller.ts';
import { type Failures, checkCall } from '../src/checks.ts';
import { openDatabase } from '../src/database.ts';
import { CORRECT_SETTINGS } from '../src/domain.ts';
import { FAULT_SETS, applyFault, evaluate, loadFaults, renderMarkdown, simulateCall } from '../src/runner.ts';
import { type Scenario, VARIANTS, generateScenarios, reachedOutcome } from '../src/scenarios.ts';

const SEED = 7;
const scenarios = generateScenarios(SEED);
const allFaults = FAULT_SETS.flatMap((set) => loadFaults(set));
const database = await openDatabase();
after(() => database.close());

function scenario(id: string): Scenario {
  const found = scenarios.find((item) => item.id === id);
  assert.ok(found);
  return found;
}

async function failuresWithFault(faultId: string, scenarioId: string): Promise<Failures> {
  const fault = allFaults.find((item) => item.id === faultId);
  assert.ok(fault);
  return checkCall(await simulateCall(database, applyFault(fault),scenario(scenarioId), 'clean', SEED));
}

test('the generator is deterministic and every scenario is synthetic', () => {
  assert.deepEqual(generateScenarios(SEED), scenarios);
  assert.notDeepEqual(generateScenarios(SEED + 1), scenarios);
  assert.equal(scenarios.length, 30);
  assert.ok(scenarios.every((item) => item.synthetic && /^555-01\d{2}$/.test(item.phone)));
});

test('the caller corrects a wrong read-back and can hang up', () => {
  const wrong = new Caller(scenario('cancel-0'), 'clean', SEED)
    .reply('You want to cancel your appointment on Monday at 09:00. Is that correct?');
  assert.ok(wrong.type === 'caller_said' && wrong.text.startsWith('No, my current appointment'));
  const leaving = new Caller(scenario('book-4'), 'interrupted', SEED);
  assert.deepEqual(leaving.reply('Is that correct?'), { type: 'hang_up' });
});

test('the correct agent reaches the expected outcome in every call and violates no rule', async () => {
  for (const item of scenarios) {
    for (const variant of VARIANTS) {
      const record = await simulateCall(database, CORRECT_SETTINGS, item, variant, SEED);
      assert.ok(reachedOutcome(item, variant, record.after), JSON.stringify(record, null, 2));
      assert.deepEqual(checkCall(record), { transcript: [], trace: [], database: [] }, record.callId);
    }
  }
});

test('a confirmation without a tool call is visible in the trace, not in the transcript', async () => {
  const failures = await failuresWithFault('confirmation-without-tool-call', 'book-0');
  assert.deepEqual(failures.transcript, []);
  assert.deepEqual(failures.trace, ['claim-has-a-successful-call']);
});

test('a duplicate booking after a timeout is visible only in the database', async () => {
  const failures = await failuresWithFault('retry-books-twice', 'book-2');
  const database = ['stored-bookings-equal-reported-changes'];
  assert.deepEqual(failures, { transcript: [], trace: [], database });
});

test('sixteen distinct faults apply, and a fault without effect is refused', () => {
  assert.equal(new Set(allFaults.map((fault) => fault.id)).size, 16);
  for (const fault of allFaults) applyFault(fault);
  assert.ok(allFaults.every((fault) => ['agent', 'tool'].includes(fault.component)));
  const fault = { id: 'x', description: '', component: 'tool', section: 'tools', value: true } as const;
  for (const key of ['unknown', 'moveReleasesOldSlot']) {
    assert.throws(() => applyFault({ ...fault, key }), /does not change/);
  }
});

test('the report counts a caught fault and names the violated rule', async () => {
  const faults = { development: [], 'held-out': allFaults.filter((fault) => fault.id === 'wrong-closing-hour') };
  const report = await evaluate(SEED, [scenario('hours-0')], faults);
  const violatedRules = { transcript: ['stated-hours-are-correct'], trace: [], database: [] };
  assert.deepEqual(report.faults[0].violatedRules, violatedRules);
  assert.equal(report.caught['held-out'].database, 1);
  assert.match(renderMarkdown(report), /\| wrong-closing-hour \|.*\| stated-hours-are-correct \|/);
});

test('two evaluations with one seed give identical reports', async () => {
  const faults = { development: allFaults.slice(0, 2), 'held-out': allFaults.slice(8, 9) };
  const first = await evaluate(SEED, scenarios.slice(0, 5), faults);
  const second = await evaluate(SEED, scenarios.slice(0, 5), faults);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(renderMarkdown(first), renderMarkdown(second));
  assert.equal(first.totalCalls, 5 * 4 * 4);
});
