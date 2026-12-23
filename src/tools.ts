import type { PGlite } from '@electric-sql/pglite';
import { type Queryable, storeBooking } from './database.ts';
import { BUSINESS, SERVICES, toInstant } from './domain.ts';
import type { Booking, Settings, ToolCall, ToolError, ToolName, ToolResult, Weekday } from './domain.ts';

/** A timeout happens once, after the work is done. An unavailable tool never does the work. */
export type ToolFailure = { tool: ToolName; kind: 'timeout' | 'unavailable' };

const PHONE = /^555-01\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/;
const TEXT = /^.{1,200}$/;
const SERVICE = new RegExp(`^(${SERVICES.join('|')})$`);
const PARAMETERS: Record<ToolName, Record<string, RegExp>> = {
  find_slots: { day: /^(Monday|Tuesday|Wednesday|Thursday|Friday)$/ },
  create_booking: { requestKey: TEXT, phone: PHONE, customerName: TEXT, service: SERVICE, start: INSTANT },
  move_booking: { requestKey: TEXT, phone: PHONE, from: INSTANT, to: INSTANT },
  cancel_booking: { phone: PHONE, start: INSTANT },
  transfer_call: { phone: PHONE, reason: TEXT },
  take_message: { phone: PHONE, text: TEXT },
};
const DONE: ToolResult = { ok: true };

function refuse(error: ToolError): ToolResult {
  return { ok: false, error };
}

function hasValidArguments({ tool, args }: ToolCall): boolean {
  const parameters = Object.hasOwn(PARAMETERS, tool) ? Object.entries(PARAMETERS[tool]) : [];
  return parameters.length > 0
    && Object.keys(args).length === parameters.length
    && parameters.every(([name, pattern]) => typeof args[name] === 'string' && pattern.test(args[name]));
}

async function isKnownRequest(database: Queryable, requestKey: string): Promise<boolean> {
  const found = await database.query('SELECT id FROM bookings WHERE request_key = $1', [requestKey]);
  return found.rows.length > 0;
}

async function findSlots(database: Queryable, day: Weekday): Promise<string[]> {
  const { openingHour, closingHour } = BUSINESS;
  const starts = Array.from({ length: closingHour - openingHour }, (_, index) =>
    toInstant({ day, hour: openingHour + index }));
  const full = await database.query<{ start: Date }>(
    `SELECT starts_at AS start FROM bookings WHERE status = 'active'
     GROUP BY starts_at HAVING count(*) >= (SELECT count(*) FROM staff)`,
  );
  const fullStarts = full.rows.map((row) => row.start.toISOString());
  return starts.filter((start) => !fullStarts.includes(start));
}

export function createToolRunner(
  database: PGlite, settings: Settings['tools'], failure: ToolFailure | null,
): (call: ToolCall) => Promise<ToolResult> {
  let hasTimedOut = false;
  const handlers: Record<ToolName, (args: Record<string, string>) => Promise<ToolResult>> = {
    find_slots: async ({ day }) => ({ ok: true, slots: await findSlots(database, day as Weekday) }),
    create_booking: async ({ requestKey, phone, customerName, service: requested, start }) => {
      if (await isKnownRequest(database, requestKey)) return DONE;
      const service = settings.createStoresRequestedService ? requested : SERVICES[0];
      const isStored = await storeBooking(database, requestKey, { phone, customerName, service, start });
      return isStored ? DONE : refuse('slot_taken');
    },
    move_booking: ({ requestKey, phone, from, to }) => database.transaction(async (transaction) => {
      if (await isKnownRequest(transaction, requestKey)) return DONE;
      const found = await transaction.query<Omit<Booking, 'start'> & { id: number }>(
        `SELECT id, phone, customer_name AS "customerName", service FROM bookings
         WHERE phone = $1 AND starts_at = $2 AND status = 'active'`, [phone, from],
      );
      if (found.rows.length === 0) return refuse('not_found');
      const old = found.rows[0];
      if (!(await storeBooking(transaction, requestKey, { ...old, start: to }))) return refuse('slot_taken');
      if (settings.moveReleasesOldSlot) {
        await transaction.query(`UPDATE bookings SET status = 'cancelled' WHERE id = $1`, [old.id]);
      }
      return DONE;
    }),
    cancel_booking: async ({ phone, start }) => {
      if (!settings.cancelUpdatesBooking) return DONE;
      const cancelled = await database.query(
        `UPDATE bookings SET status = 'cancelled'
         WHERE phone = $1 AND starts_at = $2 AND status = 'active' RETURNING id`, [phone, start],
      );
      return cancelled.rows.length > 0 ? DONE : refuse('not_found');
    },
    transfer_call: async ({ phone, reason }) => {
      await database.query('INSERT INTO transfers (phone, reason) VALUES ($1, $2)', [phone, reason]);
      return DONE;
    },
    take_message: async ({ phone, text }) => {
      await database.query('INSERT INTO messages (phone, body) VALUES ($1, $2)', [phone, text]);
      return DONE;
    },
  };
  return async (call) => {
    if (!hasValidArguments(call)) return refuse('invalid_arguments');
    const kind = failure?.tool === call.tool ? failure.kind : null;
    if (kind === 'unavailable') return refuse('unavailable');
    const result = await handlers[call.tool](call.args);
    if (kind !== 'timeout' || hasTimedOut) return result;
    hasTimedOut = true;
    return refuse('timeout');
  };
}
