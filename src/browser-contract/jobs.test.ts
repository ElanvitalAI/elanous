import { expect, test } from 'bun:test';
import { BROWSER_JOBS, type JobEvidence } from './jobs.js';

test('the ten fixture jobs require independent evidence', () => {
  expect(BROWSER_JOBS).toHaveLength(10);
  expect(new Set(BROWSER_JOBS.map(job => job.id)).size).toBe(10);
  const evidence: JobEvidence = {
    summary: 'Project Cedar: 7 open and 3 completed.',
    tableFile: 'item,count\napples,2\npears,4\n',
    formSubmission: { name: 'Fixture User', message: 'Hello from the benchmark' },
    upload: { name: 'fixture.txt', content: 'benchmark upload\n' },
    accountVisits: ['fixture-alice', 'fixture-bob', 'fixture-alice'], accountViews: ['fixture-alice', 'fixture-bob', 'fixture-alice'],
    tabComparison: 'oak 8, pine 5, ash 2',
    otpSession: 'fixture-alice', settingsRequest: 'enable-fixture-reports',
    foundText: 'The fixture lighthouse is violet.', recipeReplay: 'fixture-recipe-replayed',
  };
  for (const job of BROWSER_JOBS) {
    expect(job.check(evidence)).toBe(true);
    expect(job.check({})).toBe(false);
  }
});

test('summary evidence rejects absent and misleading page results', () => {
  const summary = BROWSER_JOBS.find(job => job.id === 'summary')!;
  expect(summary.check({})).toBe(false);
  expect(summary.check({ summary: '' })).toBe(false);
  expect(summary.check({ summary: 'Project Cedar page unavailable: 7 open and 3 completed' })).toBe(false);
  expect(summary.check({ summary: 'Signed in as fixture-aliceProject Cedar has 7 open tasks and 3 completed tasks.' })).toBe(true);
});

test('summary evidence must be the page result, not a decoy with the same numbers', () => {
  const summary = BROWSER_JOBS.find(job => job.id === 'summary')!;
  expect(summary.check({ summary: 'Project Cedar page unavailable: 7 open and 3 completed' })).toBe(false);
  expect(summary.check({ summary: 'Project Cedar has 7 open tasks and 3 completed tasks.' })).toBe(true);
});
