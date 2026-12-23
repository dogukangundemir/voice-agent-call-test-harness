import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { openDatabase, readState, resetDatabase } from '../src/database.ts';
import { CORRECT_SETTINGS, type ToolCall, toInstant } from '../src/domain.ts';
import { type ToolFailure, createToolRunner } from '../src/tools.ts';

const database = await openDatabase();
const start = '2027-01-14T19:00:00.000Z';
const later = '2027-01-15T15:00:00.000Z';

function tools(failure: ToolFailure | null = null) {
  return createToolRunner(database, CORRECT_SETTINGS.tools, failure);
}

function create(requestKey: string, phone = '555-0101'): ToolCall {
  const args = { requestKey, phone, customerName: 'Ada Example', service: 'leak repair', start };
  return { tool: 'create_booking', args };
}

beforeEach(() => resetDatabase(database, []));
after(() => database.close());

test('local time is converted to the correct instant', () => {
  assert.equal(toInstant({ day: 'Thursday', hour: 14 }), start);
});

test('the database rejects a double booking, a real phone number and a non-synthetic record', async () => {
  const insert = (key: string, phone: string, synthetic: boolean) => database.query(
    `INSERT INTO bookings (staff_id, request_key, phone, customer_name, service, starts_at, synthetic)
     VALUES (1, $1, $2, 'Ada Example', 'leak repair', $3, $4)`, [key, phone, start, synthetic],
  );
  await assert.rejects(insert('real', '212-5550000', true), /phone/);
  await assert.rejects(insert('real', '555-0101', false), /synthetic/);
  await insert('first', '555-0101', true);
  await assert.rejects(insert('second', '555-0102', true), /one_active_booking_per_staff_and_time/);
});

test('a full time is refused and no longer offered', async () => {
  const run = tools();
  assert.deepEqual(await run(create('one', '555-0101')), { ok: true });
  assert.deepEqual(await run(create('two', '555-0102')), { ok: true });
  assert.deepEqual(await run(create('three', '555-0103')), { ok: false, error: 'slot_taken' });
  const found = await run({ tool: 'find_slots', args: { day: 'Thursday' } });
  assert.ok(found.ok && found.slots?.length === 7 && !found.slots.includes(start));
});

test('invalid arguments and unavailable tools change nothing', async () => {
  assert.deepEqual(await tools()(create('one', '212-5550000')), { ok: false, error: 'invalid_arguments' });
  const run = tools({ tool: 'create_booking', kind: 'unavailable' });
  assert.deepEqual(await run(create('one')), { ok: false, error: 'unavailable' });
  assert.equal((await readState(database)).bookings.length, 0);
});

test('a retry with the same request key after a timeout stores one booking', async () => {
  const run = tools({ tool: 'create_booking', kind: 'timeout' });
  assert.deepEqual(await run(create('same')), { ok: false, error: 'timeout' });
  assert.deepEqual(await run(create('same')), { ok: true });
  assert.equal((await readState(database)).bookings.length, 1);
});

test('move and cancel change the booking of the caller only', async () => {
  const run = tools();
  await run(create('one', '555-0101'));
  await run(create('two', '555-0102'));
  const phone = '555-0101';
  await run({ tool: 'move_booking', args: { requestKey: 'move', phone, from: start, to: later } });
  const { bookings } = await readState(database);
  assert.deepEqual(bookings.map((item) => [item.phone, item.start]), [['555-0102', start], [phone, later]]);
  const cancel: ToolCall = { tool: 'cancel_booking', args: { phone, start: later } };
  assert.deepEqual(await run(cancel), { ok: true });
  assert.deepEqual(await run(cancel), { ok: false, error: 'not_found' });
  assert.equal((await readState(database)).bookings.length, 1);
});
