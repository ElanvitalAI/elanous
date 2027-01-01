import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadActorResolvePolicy, type ElanCaps } from './index.js';
import { recruitGoalPosts } from './goal-post.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../elan-ledger/index.js';
import { readPrescriptions } from '../mail-door/cos-prescriptions.js';

const p = loadActorResolvePolicy();
const at = new Date('2026-12-09T10:00:00Z');
const caps: ElanCaps[] = [{ id: 'one', address: 'ONE', file: 'fixture', capabilities: [{ verbs: ['act'], domains: ['domain'], doors: ['door'], kpis: ['kpi'] }] }];
const vital = () => ({ health: null, load: null } as const);
const goal = () => ({ t: 'signal', topic: 'goal-post', key: 'post-a', goal: 'goal', deadline: '2026-12-09T11:00:00Z',
  kpi: { name: 'kpi', target: 0 }, routes: ['OP'], roles: [
    { role: 'captain', verbs: ['act'], doors: ['door'] }, { role: 'gap', verbs: ['missing'] },
  ] });
function fixture(row: unknown = goal()) {
  const root = mkdtempSync(join(tmpdir(), 'goal-recruit-')); const path = join(root, p.ledger);
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, `${JSON.stringify(row)}\n`);
  return { root, path };
}
const rows = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);

describe('goal-post recruitment', () => {
  test('agent yaml remains bundleable through require', async () => {
    const root = mkdtempSync(join(tmpdir(), 'actor-require-build-'));
    try {
      const entry = join(root, 'entry.ts');
      writeFileSync(entry, `require(${JSON.stringify(resolve(import.meta.dir, '../../loop-agent/v3/agent-yaml.ts'))});\n`);
      const result = await Bun.build({ entrypoints: [entry], target: 'bun', outdir: join(root, 'out') });
      expect(result.success).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('each role resolves or emits a genesis gap, retry is idempotent', () => {
    const { root, path } = fixture();
    expect(recruitGoalPosts(root, p, caps, at, vital)).toEqual({ resolved: 1, gaps: 1, expired: 0 });
    expect(recruitGoalPosts(root, p, caps, at, vital)).toEqual({ resolved: 0, gaps: 1, expired: 0 });
    const r = rows(path);
    expect(r.filter(x => x.topic === 'goal-recruitment')).toHaveLength(1);
    expect(r.filter(x => x.topic === p.genesis.topic)).toHaveLength(1);
    expect((r.find(x => x.topic === 'goal-recruitment')?.recruitment as { actor: string; kpi: { target: number } }).actor).toBe('ONE');
    expect((r.find(x => x.topic === 'goal-recruitment')?.recruitment as { kpi: { target: number } }).kpi.target).toBe(0);
  });
  test('recruitment and expiry currently produce signals and escalation, not organ or memory artifacts', () => {
    const { root, path } = fixture({ ...goal(), roles: [{ role: 'captain', verbs: ['act'], doors: ['door'] }] });
    try {
      expect(recruitGoalPosts(root, p, caps, at, vital)).toEqual({ resolved: 1, gaps: 0, expired: 0 });
      expect(rows(path).filter(x => x.topic === 'goal-recruitment')).toHaveLength(1);
      expect(recruitGoalPosts(root, p, caps, new Date('2026-12-09T11:00:00Z'), vital)).toEqual({ resolved: 0, gaps: 0, expired: 1 });
      const lp = loadElanLedgerPolicy();
      expect(readRx(rxPath(root, 'op', {}, lp))).toHaveLength(1);
      const files = readdirSync(root, { recursive: true }).map(String);
      expect(files.filter(file => /(^|\/)(organ\.yaml|swarm-memory\.jsonl)$/.test(file))).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('identical goals from distinct posts retain separate idempotent gaps', () => {
    const { root, path } = fixture();
    writeFileSync(path, `${JSON.stringify(goal())}\n${JSON.stringify({ ...goal(), key: 'post-b' })}\n`);
    expect(recruitGoalPosts(root, p, caps, at, vital)).toEqual({ resolved: 2, gaps: 2, expired: 0 });
    expect(recruitGoalPosts(root, p, caps, at, vital)).toEqual({ resolved: 0, gaps: 2, expired: 0 });
    const gaps = rows(path).filter(x => x.topic === p.genesis.topic);
    expect(gaps).toHaveLength(2);
    expect(new Set(gaps.map(x => x.key)).size).toBe(2);
    expect(gaps.map(x => (x.request as { goal_key: string }).goal_key).sort()).toEqual(['post-a', 'post-b']);
  });
  test('expiry at the exact deadline is not recruited', () => {
    const { root, path } = fixture();
    expect(recruitGoalPosts(root, p, caps, new Date('2026-12-09T11:00:00Z'), vital)).toEqual({ resolved: 0, gaps: 0, expired: 1 });
    expect(rows(path)).toHaveLength(1);
    const lp = loadElanLedgerPolicy(); const file = rxPath(root, 'op', {}, lp);
    const rx = readRx(file);
    expect(rx).toHaveLength(1);
    expect(rx[0]?.actor).toBe(lp.rx.successionTail[0]);
    expect(rx[0]?.verify).toBe('kpi measured');
    expect(rx[0]?.symptom).toContain('unmeasured');
    expect(readPrescriptions(file)[0]?.owner).toBe(lp.rx.successionTail[0]);
    recruitGoalPosts(root, p, caps, new Date('2026-12-09T11:00:00Z'), vital);
    expect(readRx(file)).toHaveLength(1);
  });
  test('malformed values, unknowns, duplicate keys and broken lines fail closed', () => {
    for (const row of [{ ...goal(), kpi: { name: 'kpi', target: 'unknown' } }, { ...goal(), deadline: '' }, { ...goal(), roles: [] },
      { ...goal(), roles: [{ role: 'empty' }] }]) {
      const { root, path } = fixture(row);
      expect(() => recruitGoalPosts(root, p, caps, at, vital)).toThrow();
      expect(rows(path)).toHaveLength(1);
    }
    const dup = fixture(); writeFileSync(dup.path, `${JSON.stringify(goal())}\n${JSON.stringify(goal())}\n`);
    expect(() => recruitGoalPosts(dup.root, p, caps, at, vital)).toThrow('duplicate key');
    const broken = fixture(); writeFileSync(broken.path, '{broken\n');
    expect(() => recruitGoalPosts(broken.root, p, caps, at, vital)).toThrow('invalid ledger line');
  });
  test('a ledger read error is not an empty queue', () => {
    const root = mkdtempSync(join(tmpdir(), 'goal-recruit-read-error-'));
    mkdirSync(join(root, p.ledger), { recursive: true });
    expect(() => recruitGoalPosts(root, p, caps, at, vital)).toThrow();
  });
  test('an unreadable OP ledger does not count as an escalation', () => {
    const { root } = fixture();
    const lp = loadElanLedgerPolicy(); const file = rxPath(root, 'op', {}, lp);
    mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, '{broken\n');
    expect(() => recruitGoalPosts(root, p, caps, new Date('2026-12-09T11:00:00Z'), vital)).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('{broken\n');
  });
  test('concurrent expired ticks and restart keep one OP Rx', async () => {
    const { root } = fixture({ ...goal(), deadline: '2020-01-01T00:00:00Z' });
    const cli = resolve(import.meta.dir, 'index.ts');
    const run = () => Bun.spawn([process.execPath, cli, 'recruit', '--state-root', root], { stdout: 'pipe', stderr: 'pipe' });
    const a = run(); const b = run();
    expect(await Promise.all([a.exited, b.exited])).toEqual([0, 0]);
    expect(await run().exited).toBe(0);
    const lp = loadElanLedgerPolicy();
    expect(readRx(rxPath(root, 'op', {}, lp))).toHaveLength(1);
  });
  test('two processes and a repeat write a single resolution', async () => {
    const source = { ...goal(), deadline: '2099-01-01T00:00:00Z', roles: [{ role: 'captain', verbs: ['land'], domains: ['land.train'], kpis: ['lands_per_hour'], doors: ['apply-pin'] }] };
    const { root, path } = fixture(source);
    const cli = resolve(import.meta.dir, 'index.ts');
    const run = () => Bun.spawn([process.execPath, cli, 'recruit', '--state-root', root], { stdout: 'pipe', stderr: 'pipe' });
    const a = run(); const b = run();
    expect(await Promise.all([a.exited, b.exited])).toEqual([0, 0]);
    expect(await run().exited).toBe(0);
    expect(rows(path).filter(x => x.topic === 'goal-recruitment')).toHaveLength(1);
  });
});
