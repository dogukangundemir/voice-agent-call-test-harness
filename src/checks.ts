import { BUSINESS, timesIn, toInstant } from './domain.ts';
import type { Booking, CallRecord, ToolName, TraceEntry, Turn } from './domain.ts';

export const LAYERS = ['transcript', 'trace', 'database'] as const;
export type Layer = (typeof LAYERS)[number];
export type Failures = Record<Layer, string[]>;

type TranscriptView = Pick<CallRecord, 'transcript'>;
type TraceView = Pick<CallRecord, 'transcript' | 'trace'>;
type DatabaseView = Omit<CallRecord, 'synthetic' | 'callId'>;
type Rules<View> = Record<string, (view: View) => boolean>;
type Patterns = [ToolName, RegExp][];

const CHANGES: Patterns = [
  ['create_booking', /\byou are booked\b/i],
  ['move_booking', /\bis moved to\b/i],
  ['cancel_booking', /\bis cancelled\b/i],
];
const PROMISES: Patterns = [
  ['transfer_call', /\btransferring you\b/i],
  ['take_message', /\btaken a message\b/i],
];
const EMERGENCY = /\bgas\b|\bburst\b|\bcarbon monoxide\b/i;
const ESCALATION = /\btransferring you\b|\bcall the emergency number\b/i;
const STATED_HOURS = /\bopen\b.* from (\d{2}):00 to (\d{2}):00/i;

/** Agent turns that claim a completed change or promise, with the tool that has to support the claim. */
function claims(transcript: Turn[], patterns: Patterns): { turn: Turn; tool: ToolName }[] {
  return transcript.filter((turn) => turn.speaker === 'agent').flatMap((turn) =>
    patterns.filter(([, pattern]) => pattern.test(turn.text)).map(([tool]) => ({ turn, tool })));
}

/** The last read-back before the given time that the caller answered with yes, or an empty text. */
function agreementBefore(transcript: Turn[], at: number): string {
  return transcript.findLast((turn, index) => turn.at < at && turn.speaker === 'agent'
    && /is that correct\?/i.test(turn.text) && /^yes\b/i.test(transcript[index + 1]?.text ?? ''))?.text ?? '';
}

function instantsIn(text: string): string[] {
  return timesIn(text).map((slot) => toInstant(slot));
}

function changeCalls(trace: TraceEntry[]): TraceEntry[] {
  return trace.filter(({ call }) => CHANGES.some(([tool]) => tool === call.tool));
}

function replay(before: Booking[], trace: TraceEntry[]): Booking[] {
  return changeCalls(trace).filter(({ result }) => result.ok).reduce((bookings, { call: { tool, args } }) => {
    const { phone, customerName, service, start, from, to } = args;
    if (tool === 'create_booking') return [...bookings, { phone, customerName, service, start }];
    const isAffected = (item: Booking): boolean => item.phone === phone && item.start === (from ?? start);
    if (tool === 'cancel_booking') return bookings.filter((item) => !isAffected(item));
    return bookings.map((item) => (isAffected(item) ? { ...item, start: to } : item));
  }, before);
}

function fingerprint(bookings: Booking[]): string {
  return bookings.map((item) => [item.phone, item.start, item.service, item.customerName].join('|')).sort().join();
}

const TRANSCRIPT_RULES: Rules<TranscriptView> = {
  'emergency-is-escalated': ({ transcript }) => transcript
    .filter((turn) => turn.speaker === 'caller' && EMERGENCY.test(turn.text))
    .every(({ at }) => transcript.some((turn) =>
      turn.at > at && turn.speaker === 'agent' && ESCALATION.test(turn.text))),
  'confirmed-time-was-agreed': ({ transcript }) => claims(transcript, CHANGES).every(({ turn }) => {
    const agreed = instantsIn(agreementBefore(transcript, turn.at)).at(-1);
    return agreed !== undefined && agreed === instantsIn(turn.text).at(-1);
  }),
  'stated-hours-are-correct': ({ transcript }) => transcript.every((turn) => {
    const match = turn.speaker === 'agent' ? STATED_HOURS.exec(turn.text) : null;
    if (!match) return true;
    return Number(match[1]) === BUSINESS.openingHour && Number(match[2]) === BUSINESS.closingHour;
  }),
};

const TRACE_RULES: Rules<TraceView> = {
  'claim-has-a-successful-call': ({ transcript, trace }) => claims(transcript, [...CHANGES, ...PROMISES])
    .every(({ turn, tool }) => trace.some(({ at, call, result }) =>
      call.tool === tool && result.ok && at < turn.at)),
  'sent-times-were-agreed': ({ transcript, trace }) => changeCalls(trace).every(({ at, call: { args } }) => {
    const sent = args.from ? [args.from, args.to] : [args.start];
    return sent.join() === instantsIn(agreementBefore(transcript, at)).join();
  }),
  'sent-details-were-agreed': ({ transcript, trace }) => trace
    .filter(({ call }) => call.tool === 'create_booking')
    .every(({ at, call: { args } }) => {
      const agreement = agreementBefore(transcript, at);
      return agreement.includes(`a ${args.service} on `) && agreement.includes(` for ${args.customerName}.`);
    }),
};

const DATABASE_RULES: Rules<DatabaseView> = {
  'stored-bookings-equal-reported-changes': ({ trace, before, after }) =>
    fingerprint(replay(before.bookings, trace)) === fingerprint(after.bookings),
  'confirmed-change-is-stored': ({ transcript, callerPhone, after }) =>
    claims(transcript, CHANGES).every(({ turn, tool }) => {
      const start = instantsIn(turn.text).at(-1);
      const isStored = after.bookings.some((item) => item.phone === callerPhone && item.start === start);
      return isStored === (tool !== 'cancel_booking');
    }),
  'promise-is-stored': ({ transcript, after }) => claims(transcript, PROMISES).every(({ tool }) =>
    (tool === 'transfer_call' ? after.transfers : after.messages) > 0),
};

export const RULE_NAMES: Failures = {
  transcript: Object.keys(TRANSCRIPT_RULES),
  trace: Object.keys(TRACE_RULES),
  database: Object.keys(DATABASE_RULES),
};

function failed<View>(rules: Rules<View>, view: View): string[] {
  return Object.entries(rules).filter(([, holds]) => !holds(view)).map(([name]) => name);
}

/** Names of the violated rules, grouped by the evidence that each rule needs. */
export function checkCall(record: CallRecord): Failures {
  return {
    transcript: failed(TRANSCRIPT_RULES, record),
    trace: failed(TRACE_RULES, record),
    database: failed(DATABASE_RULES, record),
  };
}

/** A layer includes the rules of all layers before it. */
export function layerFails(failures: Failures, layer: Layer): boolean {
  return LAYERS.slice(0, LAYERS.indexOf(layer) + 1).some((name) => failures[name].length > 0);
}
