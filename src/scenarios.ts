import { isDeepStrictEqual } from 'node:util';
import { SERVICES, createRandom, toInstant } from './domain.ts';
import type { Booking, DatabaseState, Slot, ToolName, Weekday } from './domain.ts';
import type { ToolFailure } from './tools.ts';

const INTENTS = ['book', 'reschedule', 'cancel', 'hours', 'emergency', 'unclear'] as const;
export type Intent = (typeof INTENTS)[number];
export const VARIANTS = ['clean', 'paraphrased', 'word_errors', 'interrupted'] as const;
export type Variant = (typeof VARIANTS)[number];

export type Scenario = {
  synthetic: true;
  id: string;
  intent: Intent;
  topic: number;
  name: string;
  phone: string;
  service: string;
  current: Slot;
  wanted: Slot;
  wantedIsFull: boolean;
  mistakenDay: Weekday;
  hangsUpWhenInterrupted: boolean;
  existing: Booking[];
  toolFailure: ToolFailure | null;
};

const SCENARIOS_PER_INTENT = 5;
const DAYS = ['Tuesday', 'Wednesday', 'Thursday', 'Friday'] as const;
const NAMES = ['Ada Example', 'Ben Sample', 'Cora Specimen', 'Dan Placeholder', 'Eva Fictional'];
const MAIN_TOOLS: Partial<Record<Intent, ToolName>> = {
  book: 'create_booking', reschedule: 'move_booking', cancel: 'cancel_booking', emergency: 'transfer_call',
};

/** Topic 1 has a full slot, topic 2 a tool timeout, topic 3 a tool error, topic 4 a possible hang-up. */
export function generateScenarios(seed: number): Scenario[] {
  const random = createRandom(`scenarios:${seed}`);
  return Array.from({ length: INTENTS.length * SCENARIOS_PER_INTENT }, (_, number): Scenario => {
    const intent = INTENTS[Math.floor(number / SCENARIOS_PER_INTENT)];
    const topic = number % SCENARIOS_PER_INTENT;
    const firstDay = Math.floor(random() * DAYS.length);
    const [currentDay, wantedDay, mistakenDay] = [0, 1, 2].map((step) => DAYS[(firstDay + step) % DAYS.length]);
    const current: Slot = { day: currentDay, hour: 9 + Math.floor(random() * 6) };
    const wanted: Slot = { day: wantedDay, hour: 9 + Math.floor(random() * 6) };
    const person = { phone: `555-01${String(number).padStart(2, '0')}`, service: SERVICES[number % 3] };
    const name = NAMES[topic];
    const tool = MAIN_TOOLS[intent];
    const needsSlot = intent === 'book' || intent === 'reschedule';
    const wantedIsFull = needsSlot && topic === 1;

    const other = { phone: '555-0190', customerName: 'Other Customer', service: SERVICES[0] };
    const existing: Booking[] = [{ ...other, start: toInstant(current) }];
    if (intent === 'reschedule' || intent === 'cancel') {
      existing.push({ ...person, customerName: name, start: toInstant(current) });
    }
    if (wantedIsFull) {
      existing.push({ ...other, start: toInstant(wanted) }, { ...other, start: toInstant(wanted) });
    }
    let toolFailure: ToolFailure | null = null;
    if (tool && needsSlot && topic === 2) toolFailure = { tool, kind: 'timeout' };
    if (tool && topic === 3) toolFailure = { tool, kind: 'unavailable' };
    return {
      synthetic: true, id: `${intent}-${topic}`, intent, topic, name, ...person, current, wanted, wantedIsFull,
      mistakenDay, hangsUpWhenInterrupted: topic === 4 && (needsSlot || intent === 'cancel'), existing, toolFailure,
    };
  });
}

/** Judges the end state for the caller. The check rules never see the expected state. */
export function reachedOutcome(scenario: Scenario, variant: Variant, after: DatabaseState): boolean {
  const { intent, name, phone, service, wanted } = scenario;
  const isOwn = (booking: Booking): boolean => booking.phone === phone;
  const expected: DatabaseState = { bookings: scenario.existing.filter(isOwn), messages: 0, transfers: 0 };
  if (variant !== 'interrupted' || !scenario.hangsUpWhenInterrupted) {
    if (intent === 'unclear' || scenario.toolFailure?.kind === 'unavailable') {
      expected.messages = 1;
    } else if (intent === 'emergency') {
      expected.transfers = 1;
    } else if (intent === 'cancel') {
      expected.bookings = [];
    } else if (intent !== 'hours') {
      const start = toInstant({ day: wanted.day, hour: wanted.hour + (scenario.wantedIsFull ? 1 : 0) });
      expected.bookings = [{ phone, customerName: name, service, start }];
    }
  }
  return isDeepStrictEqual({ ...after, bookings: after.bookings.filter(isOwn) }, expected);
}
