import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileAgentMemory } from './memory.js';
import { graphBodyTick, readGraphBody } from './v3/graph-body.js';
import type { AgentBody, AgentPorts, Observation } from './runtime.js';

const now = new Date('2026-12-21T00:24:00Z');
const healthy: Observation = { kpi: 0, subjects: [], facts: ['No open runs'] };

async function exercise(observation: Observation | Error, opts: { plan?: AgentBody['plan']; level?: 'live' | 'shadow'; flow?: AgentPorts['flowKpi'] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'monitor-receipt-'));
  try {
    const card = readGraphBody('run-supervisor-agent').card;
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    if (opts.level) memory.setLevel(opts.level, card.supervisor, 'test', now);
    const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null, ...(opts.flow ? { flowKpi: opts.flow } : {}) };
    const body: AgentBody = { observe: () => { if (observation instanceof Error) throw observation; return observation; }, plan: opts.plan ?? (() => []), actions: {} };
    const { report } = await graphBodyTick('run-supervisor-agent', { stateRoot: root, now, body, ports });
    return { report, rows: memory.cases(100) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('healthy idle graph tick records a monitoring pass rather than a repair', async () => {
  const { report, rows } = await exercise(healthy);
  expect(report.kpiOk).toBe(true);
  expect(report.acted).toEqual([]);
  expect(rows.filter(r => r.kind === 'monitor').map(r => r.why)).toEqual([expect.stringContaining('No open runs')]);
});

test('unknown, unreadable, partial, shadow, refused work and flow uncertainty never become a monitoring success', async () => {
  const cases = [
    await exercise(new Error('read failed')),
    await exercise({ ...healthy, kpi: null }),
    await exercise({ ...healthy, unreadable: 'read failed' }),
    await exercise({ ...healthy, partial: true }),
    await exercise(healthy, { level: 'shadow' }),
    await exercise(healthy, { flow: () => ({ ok: null, line: 'unknown' }) }),
    await exercise(healthy, { plan: () => [{ action: 'not-authorized', target: 'x', why: 'repair needed' }] }),
    await exercise({ ...healthy, kpi: 1 }),
  ];
  for (const result of cases) expect(result.rows.filter(r => r.kind === 'monitor')).toEqual([]);
  expect(cases[0]!.report.error).toContain('read failed');
  expect(cases[1]!.report.kpi).toBeNull();
  expect(cases[6]!.rows.some(r => r.kind === 'planned')).toBe(true);
  expect(cases[7]!.report.kpiOk).toBe(false);
});
