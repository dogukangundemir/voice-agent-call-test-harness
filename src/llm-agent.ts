import type { Agent, AgentAction, AgentEvent } from './agent.ts';
import { SERVICES, describeSlot, toInstant, toSlot } from './domain.ts';
import type { Settings, ToolCall, ToolName, ToolResult, Weekday } from './domain.ts';

export type Endpoint = { baseUrl: string; model: string; apiKey: string };
type ModelCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type Message = { role: string; content: string | null; tool_calls?: ModelCall[]; tool_call_id?: string };

const TIMEOUT_IN_MILLISECONDS = 60_000;
const DAY = { type: 'string', enum: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] };
const HOUR = { type: 'integer', description: 'Local hour from 0 to 23' };
const TOOLS: Record<ToolName, { description: string; parameters: Record<string, object> }> = {
  find_slots: { description: 'List the free times on one day.', parameters: { day: DAY } },
  create_booking: {
    description: 'Book an appointment.',
    parameters: { customerName: { type: 'string' }, service: { type: 'string', enum: SERVICES }, day: DAY, hour: HOUR },
  },
  move_booking: {
    description: 'Move an existing appointment.',
    parameters: { fromDay: DAY, fromHour: HOUR, toDay: DAY, toHour: HOUR },
  },
  cancel_booking: { description: 'Cancel an existing appointment.', parameters: { day: DAY, hour: HOUR } },
  transfer_call: {
    description: 'Transfer an emergency to the engineer on call.', parameters: { reason: { type: 'string' } },
  },
  take_message: { description: 'Leave a message for a colleague.', parameters: { text: { type: 'string' } } },
};

/** The environment decides which server is used, so that no key or provider is part of the code. */
export function endpointFrom(environment: NodeJS.ProcessEnv): Endpoint {
  const { LLM_BASE_URL: baseUrl, LLM_MODEL: model, LLM_API_KEY: apiKey = '' } = environment;
  if (!baseUrl || !model) throw new Error('Set LLM_BASE_URL and LLM_MODEL, and LLM_API_KEY if the server needs one');
  return { baseUrl: baseUrl.replace(/\/+$/, ''), model, apiKey };
}

function describePolicy({ openingHour, closingHour, maximumUnclearTurns, phrases }: Settings['instructions']): string {
  return `You are the phone receptionist of a heating company. You book, move and cancel appointments.
The services are: ${SERVICES.join(', ')}. The company is open Monday to Friday from ${openingHour} to ${closingHour}.

Rules:
- Gas smell, a burst pipe or carbon monoxide is an emergency: call transfer_call at once.
- Before you book or move, call find_slots for the wanted day. If the time is taken, offer the next free one.
- Before you book, move or cancel, read the details back and wait for a yes.
- Say that something is done only after its tool has returned ok.
- After a timeout, repeat the same call once. After any other error, call take_message.
- If you do not understand the caller, repeat your question. After ${maximumUnclearTurns} unclear answers, call take_message.
- Call one tool at a time. Do not write text next to a tool call.

Always answer with one of these sentences and fill in the braces. Write times like "Thursday at 14:00".
${Object.entries(phrases).map(([name, phrase]) => `- ${name}: ${phrase}`).join('\n')}`;
}

/** Receptionist driven by a language model behind an OpenAI-compatible chat completions endpoint. */
export class LlmAgent implements Agent {
  private readonly endpoint: Endpoint;
  private readonly settings: Settings;
  private readonly messages: Message[];
  private callId = '';
  private phone = '';
  private pendingId = '';

  constructor(endpoint: Endpoint, settings: Settings) {
    this.endpoint = endpoint;
    this.settings = settings;
    this.messages = [{ role: 'system', content: describePolicy(settings.instructions) }];
  }

  async next(event: AgentEvent): Promise<AgentAction> {
    if (event.type === 'call_started') {
      this.callId = event.callId;
      this.phone = event.callerPhone;
      const text = this.settings.instructions.phrases.opening;
      this.messages.push({ role: 'assistant', content: text });
      return { type: 'say', text };
    }
    if (event.type === 'caller_said' && /\bgoodbye\.$/i.test(event.text)) return { type: 'end_call' };
    if (event.type === 'tool_result') {
      this.messages.push({ role: 'tool', tool_call_id: this.pendingId, content: this.describeResult(event.result) });
    } else {
      this.messages.push({ role: 'user', content: event.type === 'silence' ? '[silence]' : event.text });
    }
    return this.decide();
  }

  private async decide(): Promise<AgentAction> {
    const reply = await this.complete();
    const request = reply.tool_calls?.[0];
    if (!request) {
      const text = reply.content?.trim();
      if (!text) throw new Error('The model returned neither text nor a tool call');
      this.messages.push({ role: 'assistant', content: text });
      return { type: 'say', text };
    }
    this.messages.push({ role: 'assistant', content: null, tool_calls: [request] });
    this.pendingId = request.id;
    return { type: 'call_tool', call: this.toToolCall(request) };
  }

  private async complete(): Promise<Message> {
    const { baseUrl, model, apiKey } = this.endpoint;
    const tools = Object.entries(TOOLS)
      .filter(([name]) => this.settings.tools.available.includes(name))
      .map(([name, { description, parameters }]) => ({
        type: 'function',
        function: {
          name, description,
          parameters: { type: 'object', properties: parameters, required: Object.keys(parameters) },
        },
      }));
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey && { authorization: `Bearer ${apiKey}` }) },
      body: JSON.stringify({ model, messages: this.messages, tools }),
      signal: AbortSignal.timeout(TIMEOUT_IN_MILLISECONDS),
    });
    if (!response.ok) throw new Error(`The model endpoint answered with status ${response.status}`);
    const body = await response.json() as { choices?: { message?: Message }[] };
    const message = body.choices?.[0]?.message;
    if (!message) throw new Error('The model endpoint returned no message');
    return message;
  }

  /** Unusable arguments are passed on as they are; the tool runner refuses them and the model sees the error. */
  private toToolCall({ function: { name, arguments: json } }: ModelCall): ToolCall {
    const tool = name as ToolName;
    const { phone } = this;
    let input: Record<string, unknown>;
    try {
      input = Object(JSON.parse(json || '{}')) as Record<string, unknown>;
    } catch {
      return { tool, args: {} };
    }
    const text = (key: string): string => String(input[key] ?? '');
    const instant = (day: string, hour: string): string => {
      const slot = { day: text(day) as Weekday, hour: Number(input[hour]) };
      const isUsable = DAY.enum.includes(slot.day) && Number.isInteger(slot.hour) && slot.hour >= 0 && slot.hour < 24;
      return isUsable ? toInstant(slot, this.settings.tools.utcOffsetHours) : '';
    };
    // The key depends on the wanted time: a repeated call is recognised, a different one is not.
    const keyFor = (start: string): string => `${this.callId}-${start}`;
    switch (tool) {
      case 'find_slots':
        return { tool, args: { day: text('day') } };
      case 'create_booking': {
        const start = instant('day', 'hour');
        const customerName = text('customerName');
        return { tool, args: { requestKey: keyFor(start), phone, customerName, service: text('service'), start } };
      }
      case 'move_booking': {
        const to = instant('toDay', 'toHour');
        return { tool, args: { requestKey: keyFor(to), phone, from: instant('fromDay', 'fromHour'), to } };
      }
      case 'cancel_booking':
        return { tool, args: { phone, start: instant('day', 'hour') } };
      case 'transfer_call':
        return { tool, args: { phone, reason: text('reason') } };
      case 'take_message':
        return { tool, args: { phone, text: text('text') } };
      default:
        return { tool, args: {} };
    }
  }

  private describeResult(result: ToolResult): string {
    if (!result.ok || !result.slots) return JSON.stringify(result);
    const free = result.slots.map((instant) => describeSlot(toSlot(instant, this.settings.tools.utcOffsetHours)));
    return JSON.stringify({ ok: true, free });
  }
}
