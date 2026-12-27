import { expect, test } from 'bun:test';
import { BROWSER_JOBS, type JobEvidence } from './jobs.js';
import { runBrowserJobs, type JobBodyAdapter } from './jobs-runner.js';

const evidence: JobEvidence = {
  summary: 'Project Cedar: 7 open and 3 completed.', tableFile: 'item,count\napples,2\npears,4\n',
  formSubmission: { name: 'Fixture User', message: 'Hello from the benchmark' },
  upload: { name: 'fixture.txt', content: 'benchmark upload\n' }, accountVisits: ['fixture-alice', 'fixture-bob', 'fixture-alice'], accountViews: ['fixture-alice', 'fixture-bob', 'fixture-alice'],
  tabComparison: 'oak 8, pine 5, ash 2', otpSession: 'fixture-alice', settingsRequest: 'enable-fixture-reports',
  foundText: 'The fixture lighthouse is violet.', recipeReplay: 'fixture-recipe-replayed',
};
const keys: (keyof JobEvidence)[] = ['summary', 'tableFile', 'formSubmission', 'upload', 'accountViews', 'tabComparison', 'otpSession', 'settingsRequest', 'foundText', 'recipeReplay'];

test('removing only the relevant result makes each job fail even when all other evidence remains', () => {
  for (const [index, job] of BROWSER_JOBS.entries()) {
    expect(job.check(evidence)).toBe(true);
    const missing = { ...evidence };
    delete missing[keys[index]!];
    expect(job.check(missing)).toBe(false);
  }
});

test('an unresponsive cleanup does not prevent the next job from running', async () => {
  let count = 0;
  const adapter: JobBodyAdapter = { async createBox() {
    const index = count++;
    return { async perform() {}, async evidence() { return {}; }, async close() { if (index === 0) await new Promise(() => {}); } };
  } };
  // Source: #58994 — 200 ms allows immediate actions; 20 ms bounds the deliberately stuck cleanup.
  const rows = await runBrowserJobs({ body: 'elanous', adapter, limitMs: 200, cleanupLimitMs: 20 });
  expect(rows).toHaveLength(10);
  expect(rows[0]?.reason).toContain('cleanup failed or timed out');
  expect(rows[1]?.reason).toBe('result not verified');
  expect(count).toBe(10);
});
