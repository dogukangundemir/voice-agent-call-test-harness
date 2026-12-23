import { PGlite } from '@electric-sql/pglite';
import { type Booking, type DatabaseState, readProjectFile } from './domain.ts';

export type Queryable = Pick<PGlite, 'query'>;

const STAFF_IDS = [1, 2];

export async function openDatabase(): Promise<PGlite> {
  const database = new PGlite();
  await database.exec(readProjectFile('migrations/001_schema.sql'));
  return database;
}

/** Stores the booking with the first free staff member; the unique index decides who is free. */
export async function storeBooking(database: Queryable, requestKey: string, booking: Booking): Promise<boolean> {
  for (const staffId of STAFF_IDS) {
    const inserted = await database.query(
      `INSERT INTO bookings (staff_id, request_key, phone, customer_name, service, starts_at)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id`,
      [staffId, requestKey, booking.phone, booking.customerName, booking.service, booking.start],
    );
    if (inserted.rows.length === 1) return true;
  }
  return false;
}

export async function resetDatabase(database: PGlite, existing: Booking[]): Promise<void> {
  await database.exec('DELETE FROM bookings; DELETE FROM messages; DELETE FROM transfers;');
  for (const [index, booking] of existing.entries()) {
    const isStored = await storeBooking(database, `existing-${index}`, booking);
    if (!isStored) throw new Error(`Existing booking ${index} does not fit into the calendar`);
  }
}

export async function readState(database: Queryable): Promise<DatabaseState> {
  const bookings = await database.query<Omit<Booking, 'start'> & { start: Date }>(
    `SELECT phone, customer_name AS "customerName", service, starts_at AS start FROM bookings
     WHERE status = 'active' ORDER BY starts_at, phone, service, customer_name`,
  );
  const counts = await database.query<{ messages: number; transfers: number }>(
    `SELECT (SELECT count(*)::int FROM messages) AS messages,
            (SELECT count(*)::int FROM transfers) AS transfers`,
  );
  return {
    bookings: bookings.rows.map((row) => ({ ...row, start: row.start.toISOString() })),
    messages: counts.rows[0].messages,
    transfers: counts.rows[0].transfers,
  };
}
