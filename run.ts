import { mkdirSync, writeFileSync } from 'node:fs';
import { evaluate, loadFaults, renderMarkdown } from './src/runner.ts';
import { generateScenarios } from './src/scenarios.ts';

const SEED = 20270110;

const startedAt = performance.now();
const report = await evaluate(SEED, generateScenarios(SEED), {
  development: loadFaults('development'),
  'held-out': loadFaults('held-out'),
});
const seconds = Number(((performance.now() - startedAt) / 1000).toFixed(1));

const results = new URL('./results/', import.meta.url);
const markdown = renderMarkdown(report);
mkdirSync(results, { recursive: true });
writeFileSync(new URL('report.json', results), `${JSON.stringify(report, null, 2)}\n`);
writeFileSync(new URL('report.md', results), markdown);
writeFileSync(new URL('run-time.json', results), `${JSON.stringify({ seconds })}\n`);

console.log(markdown);
console.log(`Run time: ${seconds} seconds`);
