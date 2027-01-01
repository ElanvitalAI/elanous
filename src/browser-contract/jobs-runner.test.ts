import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatBrowserJobTable, loadBrowserJobRows, runBrowserJobs, saveBrowserJobRows, type JobBodyAdapter } from './jobs-runner.js';
import { browserJobsLimits } from './jobs-adapter.js';

test('a successful action without independent evidence is not done', async () => {
  let closed = 0;
  const adapter: JobBodyAdapter = { async createBox() { return {
    async perform(_job, _signal, count) { count.step(); },
    async evidence() { return {}; },
    async close() { closed++; },
  }; } };
  // Source: #58994 — one second leaves headroom for immediate fake actions; no timeout is expected.
  const rows = await runBrowserJobs({ body: 'elanous', adapter, limitMs: 1000 });
  expect(rows).toHaveLength(10);
  expect(rows.every(r => r.status === 'not done' && r.reason === 'result not verified' && r.steps === 1)).toBe(true);
  expect(closed).toBe(10);
  expect(formatBrowserJobTable(rows)).toContain('summary | not done;');
  expect(formatBrowserJobTable(rows)).toContain(' | not measured');
});

test('unavailable bodies are not measured and say why', async () => {
  // Source: #58994 — one second leaves headroom for the immediate unavailable adapter.
  const rows = await runBrowserJobs({ body: 'aside', adapter: { unavailableReason: 'isolated benchmark adapter not configured', async createBox() { return null; } }, job: 'summary', limitMs: 1000 });
  expect(rows[0]?.status).toBe('not measured');
  expect(rows[0]?.reason).toBe('isolated benchmark adapter not configured');
});

test('timeout stops a job, closes its box and continues with a new box', async () => {
  let made = 0, closed = 0;
  // Source: #58994 — 30 ms bounds the intentionally never-resolving fake job.
  const rows = await runBrowserJobs({ body: 'elanous', limitMs: 30, adapter: { async createBox() {
    const index = made++;
    return {
      async perform() { if (!index) await new Promise(() => {}); },
      async evidence() { return {}; },
      async close() { closed++; },
    };
  } } });
  expect(rows[0]?.reason).toBe('time limit exceeded');
  expect(rows[1]?.reason).toBe('result not verified');
  expect(made).toBe(10);
  expect(closed).toBe(10);
});

test('concurrent runs have distinct box names and persist without overwriting', async () => {
  const names: string[] = [];
  const adapter: JobBodyAdapter = { async createBox(name) {
    names.push(name);
    return { async perform() {}, async evidence() { return {}; }, async close() {} };
  } };
  const dir = await mkdtemp(join(tmpdir(), 'jobs-'));
  try {
    // Source: #58994 — one second leaves headroom for both immediate concurrent fake jobs.
    const [a, b] = await Promise.all(['elanous', 'aside'].map(body => runBrowserJobs({ body: body as 'elanous' | 'aside', adapter, job: 'summary', limitMs: 1000 })));
    expect(new Set(names).size).toBe(2);
    await Promise.all([saveBrowserJobRows(dir, a!), saveBrowserJobRows(dir, b!)]);
    const rows = await loadBrowserJobRows(dir);
    expect(rows).toHaveLength(2);
    expect(formatBrowserJobTable(rows)).toContain('summary | not done;');
    expect(formatBrowserJobTable(rows).split('\n')[2]?.match(/not done/g)).toHaveLength(2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a box created after timeout is still closed', async () => {
  let closed = false;
  // Source: #58994 — 10 ms expires before the fake box creation delayed by 30 ms below.
  const rows = await runBrowserJobs({ body: 'aside', job: 'summary', limitMs: 10, adapter: { async createBox() {
    await new Promise(resolve => setTimeout(resolve, 30));
    return { async perform() {}, async evidence() { return {}; }, async close() { closed = true; } };
  } } });
  expect(rows[0]?.reason).toBe('time limit exceeded');
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(closed).toBe(true);
});

test('Ctrl+C while a box is still being made closes that box when it arrives', async () => {
  let arrive = (): void => {}, closed = 0;
  // Source: #59705 — one second is never reached here: the interrupt ends the job first.
  const running = runBrowserJobs({ body: 'elanous', job: 'summary', limitMs: 1000, adapter: { async createBox() {
    await new Promise<void>(resolve => { arrive = resolve; });
    return { async perform() {}, async evidence() { return {}; }, async close() { closed++; } };
  } } });
  await Promise.resolve();
  process.emit('SIGINT');
  expect((await running)[0]?.reason).toBe('interrupted');
  arrive();
  await Bun.sleep(0);
  expect(closed).toBe(1);
});

test('the side-by-side table preserves a measured body and omits unavailable metrics', async () => {
  const measured: JobBodyAdapter = { async createBox() { return {
    async perform(_job, _signal, count) { count.step(); count.ask(); },
    async evidence() { return { summary: 'Project Cedar: 7 open and 3 completed.' }; },
    async close() {},
  }; } };
  const [elanous, aside] = await Promise.all([
    runBrowserJobs({ body: 'elanous', job: 'summary', limitMs: browserJobsLimits.jobMs, adapter: measured }),
    runBrowserJobs({ body: 'aside', job: 'summary', limitMs: browserJobsLimits.jobMs, adapter: { unavailableReason: 'browser unavailable', async createBox() { return null; } } }),
  ]);
  const tableRow = formatBrowserJobTable([...elanous, ...aside]).split('\n').find(line => line.startsWith('summary |'));
  expect(tableRow).toMatch(/^summary \| done; \d+ms; 1 steps; 1 asks; result verified \| not measured; browser unavailable$/);
});

test('an unavailable body is rendered without fake measurements', async () => {
  const rows = await runBrowserJobs({
    body: 'aside',
    job: 'summary',
    limitMs: browserJobsLimits.jobMs,
    adapter: { unavailableReason: 'browser unavailable', async createBox() { return null; } },
  });
  const summary = formatBrowserJobTable(rows).split('\n').find(line => line.startsWith('summary |'));
  expect(summary).toBe('summary | not measured | not measured; browser unavailable');
});
