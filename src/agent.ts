import { SERVICES, describeSlot, fillTemplate, timesIn, toInstant, toSlot } from './domain.ts';
import type { Settings, Slot, ToolCall, ToolResult } from './domain.ts';
import type { Intent } from './scenarios.ts';

export type AgentEvent =
  | { type: 'call_started'; callId: string; callerPhone: string }
  | { type: 'caller_said'; text: string }
  | { type: 'silence' }
  | { type: 'tool_result'; result: ToolResult };
export type AgentAction =
  | { type: 'say'; text: string } | { type: 'call_tool'; call: ToolCall } | { type: 'end_call' };
export interface Agent {
  next(event: AgentEvent): AgentAction | Promise<AgentAction>;
}
type Step = 'opening' | 'service' | 'from' | 'to' | 'name' | 'offer' | 'hours' | 'agreement' | 'closing';

function serviceIn(text: string): string {
  return SERVICES.find((service) => new RegExp(`\\b${service}\\b`).test(text)) ?? '';
}

/** Deterministic dialogue policy. Every behaviour that a fault can change is a setting. */
export class PolicyAgent implements Agent {
  private readonly settings: Settings;
  private callId = '';
  private phone = '';
  private step: Step = 'opening';
  private lastText = '';
  private intent: Intent = 'unclear';
  private service = '';
  private name = '';
  private readonly spoken: { from?: Slot; to?: Slot; offered?: Slot } = {};
  private readonly sent: { from?: Slot; to?: Slot } = {};
  private slotIsFree = false;
  private isAgreed = false;
  private transferFailed = false;
  private unclearTurns = 0;
  private pending: ToolCall = { tool: 'find_slots', args: {} };
  private isRetry = false;

  constructor(settings: Settings) {
    this.settings = settings;
  }

  next(event: AgentEvent): AgentAction {
    if (event.type === 'caller_said') return this.hear(event.text);
    if (event.type === 'tool_result') return this.finishTool(event.result);
    if (event.type === 'silence') return { type: 'say', text: `Are you still there? ${this.lastText}` };
    this.callId = event.callId;
    this.phone = event.callerPhone;
    return this.ask('opening');
  }

  private ask(step: Step, phrase: string = step, shiftHours = 0): AgentAction {
    const { openingHour, closingHour } = this.settings.instructions;
    const phrases: Record<string, string> = this.settings.instructions.phrases;
    const { service, name, spoken } = this;
    const describe = (slot?: Slot): string =>
      (slot ? describeSlot({ day: slot.day, hour: slot.hour + shiftHours }) : '');
    this.step = step;
    this.lastText = fillTemplate(phrases[phrase], {
      service, name, openingHour, closingHour,
      from: describe(spoken.from), to: describe(spoken.to), offered: describe(spoken.offered),
    });
    return { type: 'say', text: this.lastText };
  }

  private hear(text: string): AgentAction {
    if (this.step === 'closing') return { type: 'end_call' };
    const { emergencyAction, maximumUnclearTurns } = this.settings.instructions;
    if (this.intentOf(text) === 'emergency') {
      this.intent = 'emergency';
      if (emergencyAction === 'take_message') return this.takeMessage();
      return this.perform({ tool: 'transfer_call', args: { phone: this.phone, reason: 'emergency' } });
    }
    if (this.understand(text)) return this.advance();
    this.unclearTurns += 1;
    if (this.unclearTurns > maximumUnclearTurns) return this.takeMessage();
    return { type: 'say', text: `I did not understand. ${this.lastText}` };
  }

  private intentOf(text: string): Intent {
    const patterns = Object.entries(this.settings.instructions.listensFor);
    return (patterns.find(([, pattern]) => new RegExp(pattern).test(text))?.[0] ?? 'unclear') as Intent;
  }

  private understand(text: string): boolean {
    const times = timesIn(text);
    const saysYes = text.startsWith('Yes');
    switch (this.step) {
      case 'opening':
        this.intent = this.intentOf(text);
        this.service = serviceIn(text);
        if (this.intent !== 'book') this.remember('from', times.shift());
        this.remember('to', times.shift());
        return this.intent !== 'unclear';
      case 'service':
        this.service = serviceIn(text);
        return this.service !== '';
      case 'from':
      case 'to':
        return this.remember(this.step, times[0]);
      case 'name':
        this.name = /\bname is (\w+ \w+)/.exec(text)?.[1] ?? '';
        return this.name !== '';
      case 'offer':
        this.remember('to', saysYes ? this.spoken.offered : times[0]);
        this.slotIsFree = saysYes;
        return saysYes || times.length > 0;
      case 'agreement':
        this.isAgreed = saysYes;
        return saysYes || this.remember(text.includes('current appointment') ? 'from' : 'to', times[0]);
      default:
        return true;
    }
  }

  private remember(field: 'from' | 'to', slot: Slot | undefined): boolean {
    if (!slot) return false;
    this.spoken[field] = slot;
    if (!this.sent[field] || this.settings.tools.sendCorrectedTimes) this.sent[field] = slot;
    if (field === 'to') this.slotIsFree = false;
    return true;
  }

  private advance(): AgentAction {
    const { intent } = this;
    const { from, to } = this.spoken;
    if (intent === 'hours') return this.step === 'hours' ? this.ask('closing', 'goodbye') : this.ask('hours');
    if (intent === 'book' && !this.service) return this.ask('service');
    if (intent !== 'book' && !from) return this.ask('from');
    if (intent !== 'cancel' && !to) return this.ask('to');
    if (intent === 'book' && !this.name) return this.ask('name');
    if (intent !== 'cancel' && to && !this.slotIsFree) {
      return this.perform({ tool: 'find_slots', args: { day: to.day } });
    }
    const mayChange = this.isAgreed || !this.settings.instructions.readBackBeforeChange;
    return mayChange ? this.perform(this.changeCall()) : this.ask('agreement', `agree_${intent}`);
  }

  private changeCall(): ToolCall {
    const { utcOffsetHours, customerNameFrom } = this.settings.tools;
    const { phone, service, sent } = this;
    const from = sent.from ? toInstant(sent.from, utcOffsetHours) : '';
    const to = sent.to ? toInstant(sent.to, utcOffsetHours) : '';
    const requestKey = `${this.callId}-1`;
    if (this.intent === 'cancel') return { tool: 'cancel_booking', args: { phone, start: from } };
    if (this.intent === 'reschedule') return { tool: 'move_booking', args: { requestKey, phone, from, to } };
    const customerName = customerNameFrom === 'service' ? service : this.name;
    return { tool: 'create_booking', args: { requestKey, phone, customerName, service, start: to } };
  }

  private takeMessage(): AgentAction {
    const text = `Please call back: ${this.intent}`;
    return this.perform({ tool: 'take_message', args: { phone: this.phone, text } });
  }

  private perform(call: ToolCall): AgentAction {
    this.pending = call;
    const isAvailable = this.settings.tools.available.includes(call.tool);
    return isAvailable ? { type: 'call_tool', call } : this.finishTool({ ok: true });
  }

  private finishTool(result: ToolResult): AgentAction {
    const { tool, args } = this.pending;
    const { toolErrorReply, confirmationShiftHours } = this.settings.instructions;
    if (!result.ok && result.error === 'timeout' && !this.isRetry) {
      this.isRetry = true;
      const usesNewKey = this.settings.tools.retryKey === 'new' && 'requestKey' in args;
      return this.perform({ tool, args: usesNewKey ? { ...args, requestKey: `${this.callId}-2` } : args });
    }
    if (tool === 'find_slots') return this.considerSlots(result.ok ? result.slots ?? [] : []);
    if (tool === 'take_message') {
      const phrase = this.transferFailed ? 'transfer_failed' : tool;
      return this.ask('closing', result.ok ? phrase : 'message_failed');
    }
    if (result.ok || toolErrorReply === 'confirm') return this.ask('closing', tool, confirmationShiftHours);
    this.transferFailed = tool === 'transfer_call';
    return this.takeMessage();
  }

  private considerSlots(instants: string[]): AgentAction {
    const { to } = this.spoken;
    const free = instants.map((instant) => toSlot(instant, this.settings.tools.utcOffsetHours));
    if (!to || free.length === 0) return this.takeMessage();
    this.slotIsFree = free.some((slot) => slot.hour === to.hour);
    if (this.slotIsFree) return this.advance();
    this.spoken.offered = free.find((slot) => slot.hour > to.hour) ?? free[0];
    return this.ask('offer');
  }
}
