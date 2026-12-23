import wording from '../config/caller.json' with { type: 'json' };
import { type Slot, createRandom, describeSlot, fillTemplate, timesIn } from './domain.ts';
import type { Scenario, Variant } from './scenarios.ts';

export type CallerEvent = { type: 'caller_said'; text: string } | { type: 'silence' } | { type: 'hang_up' };

const WORD_ERRORS: Record<string, string> = wording.wordErrors;
const CONFUSABLE = new RegExp(`\\b(${Object.keys(WORD_ERRORS).join('|')})\\b`, 'g');
const MAXIMUM_WORD_ERRORS = 2;

function isSameSlot(left: Slot | undefined, right: Slot): boolean {
  return left?.day === right.day && left.hour === right.hour;
}

export class Caller {
  private readonly scenario: Scenario;
  private readonly variant: Variant;
  private readonly random: () => number;
  private readonly hangsUp: boolean;
  private wanted: Slot;
  private staysSilent: boolean;
  private wordErrors = 0;

  constructor(scenario: Scenario, variant: Variant, seed: number) {
    this.scenario = scenario;
    this.variant = variant;
    this.random = createRandom(`caller:${seed}:${scenario.id}:${variant}`);
    this.hangsUp = variant === 'interrupted' && scenario.hangsUpWhenInterrupted;
    this.wanted = scenario.wanted;
    this.staysSilent = variant === 'interrupted' && ['hours', 'emergency', 'unclear'].includes(scenario.intent);
  }

  reply(agentText: string): CallerEvent {
    if (this.staysSilent) {
      this.staysSilent = false;
      return { type: 'silence' };
    }
    const asksForAgreement = agentText.endsWith('Is that correct?');
    if (asksForAgreement && this.hangsUp) return { type: 'hang_up' };
    if (asksForAgreement) return { type: 'caller_said', text: this.judgeReadBack(timesIn(agentText)) };
    if (agentText.endsWith('Does that suit you?')) {
      return { type: 'caller_said', text: this.judgeOffer(timesIn(agentText).at(-1)) };
    }
    const answer = this.answer(agentText);
    return { type: 'caller_said', text: this.variant === 'word_errors' ? this.garble(answer) : answer };
  }

  private answer(question: string): string {
    const { intent, service, topic, current, wanted, name } = this.scenario;
    const isParaphrased = this.variant === 'paraphrased';
    if (question.endsWith('Which service do you need?')) return `I need a ${service}.`;
    if (question.endsWith('your current appointment?')) return `It is ${this.phrase(current, intent === 'cancel')}.`;
    if (question.endsWith('time would you like?')) return `${this.phrase(wanted, true)}, please.`;
    if (question.endsWith('What name should I use?')) return `${isParaphrased ? 'The' : 'My'} name is ${name}.`;
    if (question.endsWith('Is there anything else?')) return 'No, thank you.';
    if (!question.endsWith('How can I help you?')) return 'Thank you, goodbye.';
    const openings = wording.openings[intent];
    return fillTemplate(openings[topic % openings.length][isParaphrased ? 1 : 0], {
      service, day: wanted.day, current: this.phrase(current, false), wanted: this.phrase(wanted, false),
    });
  }

  private judgeReadBack(times: Slot[]): string {
    const { intent, current } = this.scenario;
    if (intent !== 'book' && !isSameSlot(times[0], current)) {
      return `No, my current appointment is ${describeSlot(current)}.`;
    }
    const isWrong = intent !== 'cancel' && !isSameSlot(times.at(-1), this.wanted);
    return isWrong ? `No, I would like ${describeSlot(this.wanted)}.` : 'Yes, that is correct.';
  }

  private judgeOffer(offer: Slot | undefined): string {
    if (offer?.day !== this.wanted.day) return `No, I would like ${describeSlot(this.wanted)}.`;
    this.wanted = offer;
    return 'Yes, that suits me.';
  }

  private phrase({ day, hour }: Slot, canBeMistaken: boolean): string {
    if (this.variant === 'paraphrased') return `${day} at ${hour % 12 || 12} ${hour < 12 ? 'am' : 'pm'}`;
    const isMistaken = canBeMistaken && this.variant === 'interrupted' && !this.hangsUp;
    return describeSlot({ day: isMistaken ? this.scenario.mistakenDay : day, hour });
  }

  private garble(text: string): string {
    return text.replace(CONFUSABLE, (word) => {
      const isKept = this.wordErrors >= MAXIMUM_WORD_ERRORS || (this.wordErrors > 0 && this.random() < 0.5);
      if (isKept) return word;
      this.wordErrors += 1;
      return WORD_ERRORS[word];
    });
  }
}
