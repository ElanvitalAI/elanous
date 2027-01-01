// Synthetic replay of the 12-23 fed KPI read cuts recorded in op-decide.yaml (#51645).
// The live tick owns the cache and ledger; only the clock and external processes are faked.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildLiveTick, runCeoTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAST-READING-WITH-ITS-AGE',
  title: 'A failed OP KPI read uses its last value only up to 45 minutes',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'op');
    const hqRoot = join(ctx.universeRoot, 'hq');
    mkdirSync(root, { recursive: true });
    mkdirSync(hqRoot, { recursive: true });
    const start = Date.parse('2026-12-23T07:46:00Z');
    async function tick(ms: number, up: boolean, blocking = false) {
      const nowMs = start + ms;
      const t = await buildLiveTick({
        root, hqRoot, nowMs, clock: () => 0, readbackMs: 1,
        loadPerCpu: () => 0, ps: () => '', git: () => null, cwds: () => [],
        start: () => ({ pid: 4242, exited: Promise.resolve(0), unref: () => {}, tail: () => '' }),
        spawn: (argv) => ({ status: up ? 0 : 143, stderr: '', stdout: !up ? '' : argv[0] === 'fed' ? '{"landedPerHour":70}' : argv[0] === 'phase' ? (blocking ? '{"active":{"by":"CROWN","why":"direction","targets":{"landsPerHour":50}}}' : '{"active":{"by":"COS","why":"calibration","targets":{"landsPerHour":50}}}') : 'null' }),
      });
      const lands: (number | null)[] = [];
      const flow = { ...t.flow, facts: (n: number | null) => { lands.push(n); return t.flow.facts(n); } };
      const row = await runCeoTick({ root, nowMs, version: '0.4.33', door: t.door, detach: t.detach, ports: t.ports, mandate: t.mandate, noReader: t.noReader, decide: t.decide, flow });
      const conflict = t.decide.crownConflict({ key: 'test', kind: 'test', subject: 'test', why: 'test', evidence: 'test', source: 'tick' });
      return { lands, unread: row.unread?.find(s => s.startsWith('fed kpi')) ?? null, conflict };
    }
    const observed = [await tick(0, true), await tick(23 * 60_000, false), await tick(45 * 60_000, false), await tick(45 * 60_000 + 1, false), await tick(46 * 60_000, true, true)];
    ctx.recorder.event('op.last-reading', { observed });
    const expected = [
      { lands: [70], unread: null, conflict: false },
      { lands: [70], unread: 'fed kpi --json: rc 143 · 0 chars of broken JSON · used the answer of 23 min ago', conflict: null },
      { lands: [70], unread: 'fed kpi --json: rc 143 · 0 chars of broken JSON · used the answer of 45 min ago', conflict: null },
      { lands: [null], unread: 'fed kpi --json: rc 143 · 0 chars of broken JSON', conflict: null },
      { lands: [70], unread: null, conflict: true },
    ];
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'last reading differs from the age contract', diff: JSON.stringify({ observed, expected }) };
  },
}];
