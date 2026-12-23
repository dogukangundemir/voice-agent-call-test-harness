import { readFileSync } from 'node:fs';
import settings from '../config/agent.json' with { type: 'json' };

export type Settings = typeof settings;
export const CORRECT_SETTINGS: Settings = settings;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
export const SERVICES = ['boiler service', 'leak repair', 'radiator check'] as const;
export const BUSINESS = { utcOffsetHours: -5, openingHour: 9, closingHour: 17 } as const;

export type Weekday = (typeof WEEKDAYS)[number];
export type Slot = { day: Weekday; hour: number };
export type ToolName =
  | 'find_slots' | 'create_booking' | 'move_booking' | 'cancel_booking' | 'transfer_call' | 'take_message';
export type ToolCall = { tool: ToolName; args: Record<string, string> };
export type ToolError = 'timeout' | 'unavailable' | 'invalid_arguments' | 'slot_taken' | 'not_found';
export type ToolResult = { ok: true; slots?: string[] } | { ok: false; error: ToolError };
export type Booking = { phone: string; customerName: string; service: string; start: string };
export type DatabaseState = { bookings: Booking[]; messages: number; transfers: number };
export type Turn = { at: number; speaker: 'agent' | 'caller'; text: string };
export type TraceEntry = { at: number; call: ToolCall; result: ToolResult };
export type CallRecord = {
  synthetic: true;
  callId: string;
  callerPhone: string;
  transcript: Turn[];
  trace: TraceEntry[];
  before: DatabaseState;
  after: DatabaseState;
};

export const HANG_UP = '[hang-up]';
const HOUR_IN_MILLISECONDS = 3_600_000;
/** Sunday of the one simulated week, 10 January 2027. */
const WEEK_START = Date.UTC(2027, 0, 10);

export function toInstant(slot: Slot, utcOffsetHours: number = BUSINESS.utcOffsetHours): string {
  const hours = WEEKDAYS.indexOf(slot.day) * 24 + slot.hour - utcOffsetHours;
  return new Date(WEEK_START + hours * HOUR_IN_MILLISECONDS).toISOString();
}

export function toSlot(instant: string, utcOffsetHours: number): Slot {
  const local = new Date(Date.parse(instant) + utcOffsetHours * HOUR_IN_MILLISECONDS);
  return { day: WEEKDAYS[local.getUTCDay()], hour: local.getUTCHours() };
}

export function describeSlot({ day, hour }: Slot): string {
  return `${day} at ${String(hour).padStart(2, '0')}:00`;
}

/** Reads times such as "Thursday at 14:00" and "Thursday at 2 pm". */
export function timesIn(text: string): Slot[] {
  const matches = text.matchAll(/\b([A-Z][a-z]+day) at (\d{1,2})(?::00| (am|pm))/g);
  return [...matches].map(([, day, digits, half]) => {
    const hour = half ? (Number(digits) % 12) + (half === 'pm' ? 12 : 0) : Number(digits);
    return { day: day as Weekday, hour };
  });
}

export function readProjectFile(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

export function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => values[key]);
}

export function createRandom(seedText: string): () => number {
  let state = 2166136261;
  for (const character of seedText) state = Math.imul(state ^ character.charCodeAt(0), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
