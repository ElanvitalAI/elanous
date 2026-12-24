import { expect, test } from 'bun:test';
import { dispatchGraphContract, emptyGraphCapabilityRegistry } from '../capabilities.js';
import { registerDesignGenJob } from './genjob-design.js';
import type { DesignGenPorts } from '../genjob-design-provider.js';
import type { GenPorts } from '../gen-job.js';

test('two graph requests store distinct branded and default drafts with their cost lines', async () => {
  const brand = { id: 'brand', name: 'Brand', swatch: { bg: '#000', fg: '#fff', accent: '#f00' }, fonts: { display: 'serif', body: 'sans-serif' } };
  const jobs = new Map<string, Parameters<DesignGenPorts['submit']>[0]>();
  const ledger = new Map<string, { provider: string; jobId: string }>();
  const saved: string[] = [], costs: number[] = [];
  const device: DesignGenPorts = {
    findSystem: async id => id === 'brand' ? brand : null,
    submit: async request => { const jobId = `job-${jobs.size + 1}`; jobs.set(jobId, request); return { jobId }; },
    poll: async jobId => ({ state: 'done', resultId: jobId }),
    fetch: async resultId => ({ bytes: new TextEncoder().encode(JSON.stringify(jobs.get(resultId))), mime: 'application/json' }),
    cost: async () => ({ usd: null, credits: null, payer: 'owner' }),
  };
  const ports: GenPorts = {
    now: () => 0, sleep: async () => {},
    store: async bytes => { saved.push(new TextDecoder().decode(bytes)); return { mediaRef: `media:${saved.length}` }; },
    ledger: { load: key => ledger.get(key) ?? null, save: (key, row) => { ledger.set(key, row); }, clear: key => { ledger.delete(key); } },
    log: row => { if (row.phase === 'cost not told') costs.push(1); },
  };
  const registry = registerDesignGenJob(emptyGraphCapabilityRegistry(), device, ports, { pollMs: 1, timeoutMs: 100 });
  const context = { graphId: 'graph', runId: 'run', outputs: {} };
  const first = await dispatchGraphContract('generation.design@1', { ...context, nodeId: 'first', input: { kind: 'screen', ask: 'Shop', systemId: 'brand' } }, registry);
  const second = await dispatchGraphContract('generation.design@1', { ...context, nodeId: 'second', input: { kind: 'deck', ask: 'Pitch' } }, registry);
  expect(first).toMatchObject({ ok: true, result: { mediaRef: 'media:1', defaultTheme: false, cost: { usd: null } } });
  expect(second).toMatchObject({ ok: true, result: { mediaRef: 'media:2', defaultTheme: true, cost: { usd: null } } });
  expect(JSON.parse(saved[0]!)).toMatchObject({ kind: 'screen', theme: brand, defaultTheme: false });
  expect(JSON.parse(saved[1]!)).toMatchObject({ kind: 'deck', theme: { id: 'default' }, defaultTheme: true });
  expect(costs).toEqual([1, 1]);
});

test('capability resumes an unanswered design job and exposes the default theme and cost', async () => {
  const rows = new Map<string, { provider: string; jobId: string }>();
  const saved: string[] = [], phases: string[] = [];
  let orders = 0, polls = 0, time = 0;
  const device: DesignGenPorts = {
    findSystem: async () => null,
    submit: async input => { expect(input.defaultTheme).toBe(true); orders++; return { jobId: 'job' }; },
    poll: async () => ++polls === 1 ? await new Promise<never>(() => {}) : { state: 'done', resultId: 'draft' },
    fetch: async () => ({ bytes: new TextEncoder().encode('draft'), mime: 'text/plain' }),
    cost: async () => ({ usd: null, credits: null, payer: 'owner' }),
  };
  const ports: GenPorts = {
    now: () => time, sleep: async ms => { time += ms; },
    store: async bytes => { saved.push(new TextDecoder().decode(bytes)); return { mediaRef: 'media:one' }; },
    ledger: { load: key => rows.get(key) ?? null, save: (key, value) => { rows.set(key, value); }, clear: key => { rows.delete(key); } },
    log: row => { phases.push(row.phase); },
  };
  const registry = registerDesignGenJob(emptyGraphCapabilityRegistry(), device, ports, { pollMs: 1, timeoutMs: 0 });
  const context = { graphId: 'graph', runId: 'run', nodeId: 'draft', input: { kind: 'screen', ask: 'Shop' }, outputs: {} };
  const first = await dispatchGraphContract('generation.design@1', context, registry);
  expect(first.ok).toBe(false);
  const second = await dispatchGraphContract('generation.design@1', context, registry);
  expect(second).toMatchObject({ ok: true, result: { mediaRef: 'media:one', defaultTheme: true, cost: { usd: null } } });
  expect(orders).toBe(1);
  expect(saved).toEqual(['draft']);
  expect(phases).toContain('cost not told');
});
