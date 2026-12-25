import type { PGlite } from '@electric-sql/pglite';
import { type Agent, type AgentEvent, PolicyAgent } from './agent.ts';
import { Caller } from './caller.ts';
import { type Failures, LAYERS, type Layer, RULE_NAMES, checkCall, layerFails } from './checks.ts';
import { openDatabase, readState, resetDatabase } from './database.ts';
import { CORRECT_SETTINGS, type CallRecord, HANG_UP, type Settings, readProjectFile } from './domain.ts';
import { type Scenario, VARIANTS, type Variant, reachedOutcome } from './scenarios.ts';
import { createToolRunner } from './tools.ts';

export const FAULT_SETS = ['development', 'held-out'] as const;
export type FaultSet = (typeof FAULT_SETS)[number];
/** The component is the program that misbehaves. The section only locates the changed setting. */
export type Fault = {
  id: string; description: string; component: 'agent' | 'tool';
  section: 'instructions' | 'tools'; key: string; value: unknown;
};
export type Report = Awaited<ReturnType<typeof evaluate>>;
type LayerCounts = Record<Layer, number>;
type CallResult = { variant: Variant; hasExpectedOutcome: boolean; failures: Failures };

const MAXIMUM_ACTIONS = 60;
const TARGET = { heldOutShare: 10 / 12, falseAlarmShare: 0.02 };

export function loadFaults(set: FaultSet): Fault[] {
  return JSON.parse(readProjectFile(`faults/${set}.json`)) as Fault[];
}

export function applyFault(fault: Fault): Settings {
  const changed = structuredClone(CORRECT_SETTINGS);
  const section: Record<string, unknown> = changed[fault.section];
  const current = section[fault.key];
  const isChange = JSON.stringify(current) !== JSON.stringify(fault.value);
  if (typeof current !== typeof fault.value || !isChange) {
    throw new Error(`Fault ${fault.id} does not change an existing setting`);
  }
  section[fault.key] = fault.value;
  return changed;
}

export async function simulateCall(
  database: PGlite, settings: Settings, scenario: Scenario, variant: Variant, seed: number,
  agent: Agent = new PolicyAgent(settings),
): Promise<CallRecord> {
  await resetDatabase(database, scenario.existing);
  const before = await readState(database);
  const caller = new Caller(scenario, variant, seed);
  const runTool = createToolRunner(database, settings.tools, scenario.toolFailure);
  const callId = `${scenario.id}-${variant}`;
  const transcript: CallRecord['transcript'] = [];
  const trace: CallRecord['trace'] = [];
  let clock = 0;
  const speak = (speaker: 'agent' | 'caller', text: string): void => {
    clock += 400 + 60 * text.length;
    transcript.push({ at: clock, speaker, text });
  };

  let event: AgentEvent = { type: 'call_started', callId, callerPhone: scenario.phone };
  for (let count = 0; count < MAXIMUM_ACTIONS; count += 1) {
    const action = await agent.next(event);
    if (action.type === 'end_call') break;
    if (action.type === 'call_tool') {
      const result = await runTool(action.call);
      clock += !result.ok && result.error === 'timeout' ? 5000 : 200;
      trace.push({ at: clock, call: action.call, result });
      event = { type: 'tool_result', result };
    } else {
      speak('agent', action.text);
      const reply = caller.reply(action.text);
      if (reply.type === 'hang_up') {
        speak('caller', HANG_UP);
        break;
      }
      speak('caller', reply.type === 'silence' ? '[silence]' : reply.text);
      event = reply;
    }
  }
  const after = await readState(database);
  return { synthetic: true, callId, callerPhone: scenario.phone, transcript, trace, before, after };
}

function perLayer<Value>(compute: (layer: Layer) => Value): Record<Layer, Value> {
  return { transcript: compute('transcript'), trace: compute('trace'), database: compute('database') };
}

export async function evaluate(seed: number, scenarios: Scenario[], faultSets: Record<FaultSet, Fault[]>) {
  const database = await openDatabase();
  const runAgent = async (settings: Settings): Promise<CallResult[]> => {
    const results: CallResult[] = [];
    for (const scenario of scenarios) {
      for (const variant of VARIANTS) {
        const record = await simulateCall(database, settings, scenario, variant, seed);
        const hasExpectedOutcome = reachedOutcome(scenario, variant, record.after);
        results.push({ variant, hasExpectedOutcome, failures: checkCall(record) });
      }
    }
    return results;
  };

  const correct = await runAgent(CORRECT_SETTINGS);
  const runFault = async (set: FaultSet, fault: Fault) => {
    const results = await runAgent(applyFault(fault));
    return {
      id: fault.id, set, component: fault.component, description: fault.description,
      callsWithWrongOutcome: results.filter((item) => !item.hasExpectedOutcome).length,
      flaggedCalls: perLayer((layer) => results.filter((item, index) =>
        layerFails(item.failures, layer) && !layerFails(correct[index].failures, layer)).length),
      violatedRules: perLayer((layer) => RULE_NAMES[layer].filter((rule) => results.some((item, index) =>
        item.failures[layer].includes(rule) && !correct[index].failures[layer].includes(rule)))),
    };
  };
  type FaultResult = Awaited<ReturnType<typeof runFault>>;
  const faults: FaultResult[] = [];
  for (const set of FAULT_SETS) {
    for (const fault of faultSets[set]) faults.push(await runFault(set, fault));
  }
  await database.close();

  const falseAlarms = (results: CallResult[]): LayerCounts =>
    perLayer((layer) => results.filter((item) => layerFails(item.failures, layer)).length);
  const caught = (set: FaultSet): LayerCounts => perLayer((layer) =>
    faults.filter((fault) => fault.set === set && fault.flaggedCalls[layer] > 0).length);
  const totalFalseAlarms = falseAlarms(correct);
  return {
    synthetic: true, seed, scenarios: scenarios.length, callsPerAgent: correct.length,
    totalCalls: correct.length * (faults.length + 1),
    correctAgent: {
      callsWithExpectedOutcome: correct.filter((item) => item.hasExpectedOutcome).length,
      falseAlarms: totalFalseAlarms,
      falseAlarmsByVariant: VARIANTS.map((variant) =>
        ({ variant, ...falseAlarms(correct.filter((item) => item.variant === variant)) })),
    },
    faultsPerSet: { development: faultSets.development.length, 'held-out': faultSets['held-out'].length },
    caught: { development: caught('development'), 'held-out': caught('held-out') },
    faults,
    caughtByOneKindOfRuleOnly: perLayer((layer) => faults.filter((fault) =>
      LAYERS.every((other) => (fault.violatedRules[other].length > 0) === (other === layer)))
      .map((fault) => fault.id)),
    missedByAllLayers: faults.filter((fault) => fault.flaggedCalls.database === 0).map((fault) => fault.id),
    target: {
      ...TARGET,
      isMet: caught('held-out').database >= TARGET.heldOutShare * faultSets['held-out'].length
        && totalFalseAlarms.database <= TARGET.falseAlarmShare * correct.length,
    },
  };
}

export function renderMarkdown(report: Report): string {
  const { correctAgent, callsPerAgent, caught, faultsPerSet } = report;
  const titles = { transcript: '(a) transcript', trace: '(b) and tool calls', database: '(c) and database' };
  const setTitles = { development: 'development', 'held-out': 'second list' };
  const list = (ids: string[]): string => ids.join(', ') || 'none';
  const row = (...cells: (string | number)[]): string => `| ${cells.join(' | ')} |`;
  const cells = (counts: LayerCounts): number[] => LAYERS.map((layer) => counts[layer]);
  const share = (set: FaultSet, layer: Layer): string => `${caught[set][layer]} of ${faultsPerSet[set]}`;
  return `# Results

Synthetic calls only. Seed ${report.seed}, ${report.scenarios} scenarios, ${callsPerAgent} calls per agent,
${report.totalCalls} calls in total. Each layer includes the evidence of the layers above it.

The second fault list is \`faults/held-out.json\`. It was not a blind test.

| Check layer | Development faults caught | Second fault list caught | False alarms |
| --- | --- | --- | --- |
${LAYERS.map((layer) => row(titles[layer], share('development', layer), share('held-out', layer),
    `${correctAgent.falseAlarms[layer]} of ${callsPerAgent} calls`)).join('\n')}

- Correct agent: expected outcome in ${correctAgent.callsWithExpectedOutcome} of ${callsPerAgent} calls.
- Target ${report.target.isMet ? 'met' : 'missed'}: layer (c) catches at least 83% (10 in 12) of the faults on the
  second list, with false alarms on at most 2% of calls.
- Missed by all layers: ${list(report.missedByAllLayers)}.
${LAYERS.map((layer) =>
    `- Caught by ${layer} rules only: ${list(report.caughtByOneKindOfRuleOnly[layer])}.`).join('\n')}

## False alarms by caller variant

| Variant | (a) | (b) | (c) |
| --- | --- | --- | --- |
${correctAgent.falseAlarmsByVariant.map((item) => row(item.variant, ...cells(item))).join('\n')}

## Flagged calls by fault

The component is the program that misbehaves: the agent, or a tool that it calls.

| Fault | Set | Component | Calls with wrong database end state | (a) | (b) | (c) | Violated rules |
| --- | --- | --- | --- | --- | --- | --- | --- |
${report.faults.map((fault) => row(fault.id, setTitles[fault.set], fault.component,
    fault.callsWithWrongOutcome, ...cells(fault.flaggedCalls),
    list(LAYERS.flatMap((layer) => fault.violatedRules[layer])))).join('\n')}
`;
}
