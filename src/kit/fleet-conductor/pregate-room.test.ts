import { describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePregate, nodePass, type ConductorDeps, type ConductorPorts } from './graph-nodes.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { nextPregateHost, pregateRoom, pregateFactsFromResource } from './index.js';
import { loadFleetPoolPolicy } from '../../worker/fleet-pool.js';
import { parse as parseYaml } from 'yaml';

const gateCost = loadFleetPoolPolicy().bodies.gate;
const roomy = { cpus: 32, load1: 10, ramFreeMb: 5 * gateCost.rssMb };
describe('pregate pool room', () => {
  test('conductor policy removes the fixed host cap', () => {
    const policy = parseYaml(readFileSync(join(import.meta.dir, '../../../graphs/policies/fleet-conductor.yaml'), 'utf8'));
    expect(policy.pregate).not.toHaveProperty('per_host');
  });
  test('resource limits, missing facts and tried hosts', () => {
    expect(pregateRoom('h', 0, roomy).room).toBe(5);
    expect(pregateRoom('h', 0, { ...roomy, load1: 32 }).room).toBe(0);
    expect(pregateRoom('h', 0, { ...roomy, ramFreeMb: gateCost.rssMb - 1 }).room).toBe(0);
    expect(pregateRoom('h', 1, null).room).toBe(0);
    expect(nextPregateHost(['h', 'spot'], ['h'], {}, { h: roomy, spot: roomy })).toBe('spot');
  });
  test('guardian GiB facts must be fresh and complete', () => {
    const now = Date.parse('2026-12-06T00:00:00Z');
    const host = { ncpu: 32, load1: 10, memAvailGb: 64, loadAt: '2026-12-05T23:55:00Z' };
    expect(pregateFactsFromResource(host, now, 15)).toEqual({ ...roomy, ramFreeMb: 65536, observedAt: host.loadAt });
    expect(pregateFactsFromResource({ ...host, loadAt: '2026-12-05T23:44:00Z' }, now, 15)).toBeNull();
    expect(pregateFactsFromResource({ ...host, memAvailGb: null }, now, 15)).toBeNull();
  });
  test('node admits one unknown host, rejects loaded host, and skips tried hosts', () => {
    const dir = conductorTestDir('pregate-fallback-');
    try {
      const rows = Object.fromEntries([1, 2, 3].map(pr => [String(pr), { pr, cell: null, world: null, version: null, state: 'queued', tried: pr === 1 ? ['unknown'] : [], requeues: 0, at: '2026-01-01T00:00:00Z' }]));
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: rows }));
      const started: Array<[number, string]> = [];
      const ports = { hosts: () => ['unknown', 'busy', 'spot'], pregateFacts: (h: string) => h === 'unknown' ? null : h === 'busy' ? { ...roomy, load1: 32 } : roomy,
        pregatePoll: () => null, pregateStart: (pr: number, h: string) => { started.push([pr, h]); return { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
      const d: ConductorDeps = { dir, now: new Date('2026-01-01T00:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
      nodePregate(d);
      expect(started).toEqual([[1, 'spot'], [2, 'unknown'], [3, 'spot']]);
      const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
      expect(ledger.pregates['2'].why).toContain('missing resource facts · progress fallback one at a time');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('a look asks only for the pull request a repair waits for, and does not walk the goals once for every settled row', () => {
    const dir = conductorTestDir('pregate-settled-');
    const values = Object.values;
    try {
      const at = '2026-01-01T00:00:00Z', head = 'a'.repeat(40);
      const pregates = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [String(i + 1), { pr: i + 1, head, cell: null, world: null, version: null, state: i % 2 ? 'merged' : 'handled', tried: [], requeues: 0, at }]));
      const goals = { REPAIR: { id: 'REPAIR', status: 'autopsy', at, triedHosts: [], repairCheck: { pr: 7, head } }, OTHER: { id: 'OTHER', status: 'done', at, triedHosts: [] } };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates }));
      const asked: number[] = [];
      const ports = { hosts: () => [], pregatePoll: () => null, prView: (pr: number) => { asked.push(pr); return { state: 'MERGED', head }; } } as unknown as ConductorPorts;
      let walks = 0;
      Object.values = ((x: object) => { if ('REPAIR' in x) walks++; return values(x); }) as typeof Object.values;
      nodePregate({ dir, now: new Date('2026-01-01T00:01:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports });
      Object.values = values;
      expect(asked).toEqual([7]);
      expect(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).goals.REPAIR.status).toBe('done');
      expect(walks).toBeLessThan(values(pregates).length);
    } finally { Object.values = values; rmSync(dir, { recursive: true, force: true }); }
  });
  test('synthetic light receipt is accepted only at the same PR head', async () => {
    const dir = conductorTestDir('pregate-head-');
    const head = '0123456789abcdef0123456789abcdef01234567';
    try {
      const rows = Object.fromEntries([1, 2].map(pr => [String(pr), { pr, cell: null, world: null, version: null, state: 'running', host: 'spot', tried: ['spot'], requeues: 0, at: '2026-01-01T00:00:00Z', startedAt: '2026-01-01T00:00:00Z' }]));
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: rows }));
      const ready: number[] = [];
      const ports = { hosts: () => [], pregatePoll: () => ({ rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head }) }),
        prView: (pr: number) => ({ state: 'OPEN', isDraft: true, head: pr === 1 ? head : 'ffffffffffffffffffffffffffffffffffffffff' }),
        prReady: (pr: number) => { ready.push(pr); return true; } } as unknown as ConductorPorts;
      const d: ConductorDeps = { dir, now: new Date('2026-01-01T00:01:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
      nodePregate(d);
      const before = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
      expect(before.pregates['1']).toMatchObject({ state: 'pass', head });
      await nodePass(d);
      const after = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
      expect(ready).toEqual([1]);
      expect(after.pregates['1'].state).toBe('handled');
      expect(after.pregates['2'].state).toBe('queued');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('every running gate is reserved — an older gate and all later starts, across cycles', () => {
    const dir = conductorTestDir('pregate-snapshot-');
    try {
      const rows = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [String(i + 1), { pr: i + 1, cell: null, world: null, version: null, state: i === 0 ? 'running' : 'queued', ...(i === 0 ? { host: 'h', startedAt: '2026-01-01T00:00:00Z' } : {}), tried: [], requeues: 0, at: '2026-01-01T00:00:00Z' }]));
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: rows }));
      const ports = { hosts: () => ['h'], pregateFacts: () => ({ ...roomy, observedAt: '2026-01-01T00:01:00Z' }), pregatePoll: () => null, pregateStart: () => ({ ok: true, detail: 'ok' }) } as unknown as ConductorPorts;
      const d: ConductorDeps = { dir, now: new Date('2026-01-01T00:02:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
      nodePregate(d);
      let ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
      expect(Object.values(ledger.pregates).filter((r: any) => r.state === 'running')).toHaveLength(5);
      nodePregate({ ...d, now: new Date('2026-01-01T00:03:00Z') });
      ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
      expect(Object.values(ledger.pregates).filter((r: any) => r.state === 'running')).toHaveLength(5);
      expect(ledger.pregates['6'].why).toContain('room 0');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('external load rising then falling never releases a running gate — no double booking across ticks', () => {
    const dir = conductorTestDir('pregate-reflection-');
    try {
      const rows = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [String(i + 1), { pr: i + 1, cell: null, world: null, version: null, state: 'queued', tried: [], requeues: 0, at: '2026-01-01T00:00:00Z' }]));
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: rows }));
      let fact = { cpus: 2 * gateCost.cpu, load1: 0, ramFreeMb: 65536, observedAt: '2026-01-01T00:00:00Z' };
      let done = new Set<number>();
      const started: Array<[number, string]> = [];
      const ports = { hosts: () => ['h'], pregateFacts: () => fact, pregatePoll: (pr: number) => done.has(pr) ? { rc: 1, lastLine: '{"status":"RED","head":"abc","receipt":"/worker/receipt.json","receiptSha256":"' + 'a'.repeat(8) + '"}' } : null,
        pregateStart: (pr: number, h: string) => { started.push([pr, h]); return { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
      const d: ConductorDeps = { dir, now: new Date('2026-01-01T00:00:01Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
      const count = () => Object.values(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).pregates).filter((r: any) => r.state === 'running').length;
      nodePregate(d);
      expect(count()).toBe(2);
      // other work on the host pushes load up and RAM down (what a «reflected» guess would have read as the gates' own cost) …
      fact = { ...fact, load1: fact.cpus, ramFreeMb: 65536 - 2 * gateCost.rssMb, observedAt: '2026-01-01T00:00:04Z' };
      nodePregate({ ...d, now: new Date('2026-01-01T00:00:05Z') });
      expect(count()).toBe(2);
      // … then leaves: the two gates are still running and still reserved — no third gate
      fact = { ...fact, load1: 0, ramFreeMb: 65536, observedAt: '2026-01-01T00:00:08Z' };
      nodePregate({ ...d, now: new Date('2026-01-01T00:00:09Z') });
      expect(count()).toBe(2);
      // a gate finishing frees its reservation — and a focused-fail RED (with its receipt pointer) seals as red, never requeued
      const first = Object.values(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).pregates).find((r: any) => r.state === 'running') as { pr: number };
      done = new Set([first.pr]);
      nodePregate({ ...d, now: new Date('2026-01-01T00:00:11Z') });
      expect(count()).toBe(2);
      const sealed = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).pregates[String(first.pr)];
      expect(sealed.state).toBe('red');
      expect(sealed.requeues).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  // PREGATE-INFRA-RED-NOT-REUSED: a RED without a receipt pointer (host fault — receipt-sync, dead launcher, plain rc-only
  // line) is never sealed: it requeues and the faulty host is avoided, so the same head runs as a new job elsewhere.
  test('infra red (no receipt pointer) requeues and the faulty host is avoided', () => {
    const dir = conductorTestDir('pregate-infra-red-');
    try {
      const rows: Record<string, unknown> = {
        1: { pr: 1, cell: null, world: null, version: null, state: 'running', host: 'faulty', tried: ['faulty'], requeues: 0, at: '2026-01-01T00:00:00Z', startedAt: '2026-01-01T00:00:00Z', head: 'c'.repeat(40) },
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: rows }));
      const started: Array<[number, string]> = [], mails: string[] = [];
      const ports = { hosts: () => ['faulty', 'good'], pregateFacts: () => roomy, pregatePoll: () => ({ rc: 1, lastLine: '{"status":"RED","head":"' + 'c'.repeat(40) + '","reason":"release-worker-failed"}' }),
        pregateStart: (pr: number, h: string) => { started.push([pr, h]); return { ok: true, detail: 'ok' }; }, mail: (key: string) => { mails.push(key); return true; } } as unknown as ConductorPorts;
      const d: ConductorDeps = { dir, now: new Date('2026-01-01T00:01:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
      nodePregate(d);
      const r1 = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).pregates['1'];
      expect(r1.state).toBe('running');
      expect(r1.host).toBe('good');
      expect(r1.requeues).toBe(1);
      // the verdict's why (infra red) is the transition's audit trail on the pregate-done event; the row's why is
      // repurposed by placement to name the current state (the host it now runs on)
      const evts = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind?: string; why?: string });
      const done = evts.find(e => e.kind === 'pregate-done');
      expect(done?.why).toContain('infra red');
      expect(started).toEqual([[1, 'good']]);
      // a second infra red keeps requeuing up to requeue_max, then seals error (never a false code-red)
      for (let i = 0; i < 3; i++) {
        nodePregate({ ...d, now: new Date(`2026-01-01T00:${String(2 + i).padStart(2, '0')}:00Z`) });
        const r = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).pregates['1'];
        if (r.state === 'running') continue;
        expect(r.state).toBe('error');
        break;
      }
      expect(mails).toEqual([`pregate-unmeasured:1:${'c'.repeat(12)}`]);   // a person hears it, once
    } finally { rmSync(dir, { recursive: true, force: true }) }
  });
  test('one cycle reserves all starts and records wait and placement reasons', () => {
    const dir = conductorTestDir('pregate-room-');
    try {
      const rows = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), { pr: i + 1, cell: null, world: null, version: null, state: 'queued', tried: [], requeues: 0, at: '2026-01-01T00:00:00Z' }]));
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: rows }));
      const ports = { hosts: () => ['h'], pregateFacts: () => roomy, pregatePoll: () => null, pregateStart: () => ({ ok: true, detail: 'ok' }) } as unknown as ConductorPorts;
      const d: ConductorDeps = { dir, now: new Date('2026-01-01T00:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
      nodePregate(d);
      const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
      const all = Object.values(ledger.pregates) as Array<{ state: string; why: string }>;
      expect(all.filter(r => r.state === 'running')).toHaveLength(5);
      expect(all.filter(r => r.state === 'queued')).toHaveLength(5);
      expect(all[0]!.why).toContain('room 5 (ram');
      expect(all[5]!.why).toContain('waiting: h room 0 (ram');
      nodePregate(d);
      const again = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
      expect((Object.values(again.pregates) as Array<{ state: string }>).filter(r => r.state === 'running')).toHaveLength(5);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
