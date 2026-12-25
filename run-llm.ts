import { checkCall } from './src/checks.ts';
import { openDatabase } from './src/database.ts';
import { CORRECT_SETTINGS } from './src/domain.ts';
import { LlmAgent, endpointFrom } from './src/llm-agent.ts';
import { simulateCall } from './src/runner.ts';
import { generateScenarios, reachedOutcome } from './src/scenarios.ts';

const SEED = 20270110;
const VARIANT = 'clean';

const endpoint = endpointFrom(process.env);
// One call per request type by default; "--all" plays all 30 scenarios.
const scenarios = generateScenarios(SEED).filter(({ topic }) => process.argv.includes('--all') || topic === 0);
const database = await openDatabase();
for (const scenario of scenarios) {
  const agent = new LlmAgent(endpoint, CORRECT_SETTINGS);
  const record = await simulateCall(database, CORRECT_SETTINGS, scenario, VARIANT, SEED, agent);
  const violated = Object.values(checkCall(record)).flat();
  console.log(`\n${record.callId}`);
  for (const { speaker, text } of record.transcript) console.log(`  ${speaker}: ${text}`);
  for (const { call, result } of record.trace) console.log(`  tool: ${call.tool} ${JSON.stringify(result)}`);
  console.log(`  expected end state: ${reachedOutcome(scenario, VARIANT, record.after) ? 'yes' : 'no'}`);
  console.log(`  violated rules: ${violated.join(', ') || 'none'}`);
}
await database.close();
