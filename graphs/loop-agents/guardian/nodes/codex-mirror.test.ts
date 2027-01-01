// HOSTS-FROM-REGISTRY-TAGS — the codex mirror graph's nodes resolve targets from the registry (test universe · fake push).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readGraphFile } from '../../../../src/graph-v2/graph-document.js';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHostTagSchema } from '../../../../src/kit/resource-facts/host-tags.js';
import { resolveFacts } from '../../../../src/kit/resource-facts/facts.js';
import { dropEndedLeaseHosts, endedHosts } from '../../../../src/secret/lease-allow-list.js';
import { ledgerPath, mirrorTargets, relayRows, runNode, type NodeDeps } from './codex-mirror.js';

const schema = loadHostTagSchema();
let root: string;
// The spot check reads this machine's own seat state. A test host may have half of one, so the tests run with none.
const seatState = process.env.ELANOUS_SEAT_STATE;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'codex-mirror-node-')); process.env.ELANOUS_SEAT_STATE = join(root, 'no-seat-state'); });
afterEach(() => { rmSync(root, { recursive: true, force: true });
  if (seatState === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = seatState; });

const deps = (hosts: Record<string, unknown>, fail: string[] = [], hqHost: string | null = null): NodeDeps & { pushed: string[] } => {
  const pushed: string[] = [];
  return { pushed, stateRoot: root, now: () => new Date('2026-12-05T07:00:00Z'), schema: () => schema,
    facts: () => resolveFacts({ actors: null, ledger: null, policy: { hosts } as never, tagSchema: schema, hqHost }),   // closed world: no code-default seed hosts (they carry role:hand)
    push: h => { pushed.push(h); return fail.includes(h) ? { rc: 1, line: '실패' } : { rc: 0, line: 'codex=3 · 설치 완료' }; }, renewRelay: () => [] };
};

test('targets = role:codex-mirror active · ready hosts (never the HQ) → push each → verify against this run\'s ledger line', () => {
  const d = deps({
    m1: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] },
    m2: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] },
    gone: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'], state: 'retired' },
    sick: { roles: ['gate'], health: 'unhealthy', tags: ['role:codex-mirror'] },
    other: { roles: ['gate'], health: 'healthy', tags: ['role:review'] },
    hq: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] },
  }, [], 'hq');
  expect(runNode('targets', d)).toMatchObject({ outcome: 'ok', selector: 'role:codex-mirror | role:hand | role:codex-only-mirror', targets: ['m1', 'm2'] });
  expect(runNode('push', d)).toMatchObject({ outcome: 'ok', pushed: 2, failed: [] });
  expect(d.pushed).toEqual(['m1', 'm2']);
  expect(runNode('verify', d)).toMatchObject({ outcome: 'ok', mirrored: ['m1', 'm2'] });
  expect(JSON.parse(readFileSync(ledgerPath(root), 'utf8').trim()).results).toHaveLength(2);
});
test('a failed push fails verify · no target is a quiet run', () => {
  const d = deps({ m1: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] } }, ['m1']);
  runNode('targets', d);
  expect(runNode('push', d).outcome).toBe('fail');
  expect(runNode('verify', d)).toMatchObject({ outcome: 'fail', why: 'not mirrored: m1' });
  // the failed run goes to the autopsy node: a classified row naming the failing host
  expect(runNode('autopsy', d)).toMatchObject({ outcome: 'ok', cls: 'push-failed:m1', repeats7d: 1 });
  expect(readFileSync(join(root, 'loop-agents', 'guardian', 'autopsy.jsonl'), 'utf8')).toContain('push-failed:m1');
  expect(runNode('targets', deps({ x: { roles: ['gate'], health: 'healthy' } }))).toMatchObject({ outcome: 'none', targets: [] });
  // targets that never wrote a run still get an autopsy
  rmSync(join(root, 'host-registry'), { recursive: true, force: true });
  expect(runNode('autopsy', deps({}))).toMatchObject({ outcome: 'ok', cls: 'targets-failed' });
});
test('CODEX-MIRROR-TARGETS-DROP-TAGGED-HOST-1: two active tagged non-HQ hosts are targets and excluded HQ hosts are recorded skipped reason hq', () => {
  const d = deps({
    m1: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] },
    m2: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] },
    hq1: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] },
    hq2: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'], state: 'retired' },
    gone: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'], state: 'retired' },
  }, [], 'hq1');
  const t = mirrorTargets(d.facts(), d.schema());
  expect(t.targets).toEqual(['m1', 'm2']);
  expect(t.skipped).toEqual([{ host: 'hq1', reason: 'hq' }]);
  // retired hq2 is not a selected host at all: no target, no skipped row
  expect(t.skipped.map(s => s.host)).not.toContain('hq2');
  expect(runNode('targets', d)).toMatchObject({ outcome: 'ok', targets: ['m1', 'm2'], skipped: [{ host: 'hq1', reason: 'hq' }] });
});
test('CODEX-MIRROR-HAND-HOSTS: every ready hand host is a target with no codex-mirror tag (12-10: 0 targets · minim5 on one device login) — never the HQ', () => {
  const d = deps({
    hq: { roles: ['hand'], health: 'healthy' },
    m5: { roles: ['gate', 'hand', 'review'], health: 'healthy' },
    b1: { roles: ['gate', 'hand'], health: 'healthy' },
    spot: { roles: ['gate', 'hand', 'test'], health: 'healthy' },
    down: { roles: ['hand'], health: 'unhealthy' },
    gate: { roles: ['gate'], health: 'healthy' },
  }, [], 'hq');
  const t = mirrorTargets(d.facts(), d.schema());
  expect(t.targets).toEqual(['b1', 'm5', 'spot']);
  expect(t.skipped).toEqual([{ host: 'hq', reason: 'hq' }]);
});

// BRAIN-RELAY-LEASE-RENEW — the shipped graph walked with these nodes: the relay renewal runs first and is judged on every path.
const walk = (d: NodeDeps): { path: string[]; last: Record<string, unknown> } => {
  const g = readGraphFile(join(import.meta.dir, '../../../triggers/codex-mirror.yaml')) as {
    entry_node: string; terminal_nodes: string[]; nodes: Array<{ node_id: string; recipe?: string }>; edges: Array<{ from: string; map: Record<string, string> }> };
  const path: string[] = []; let at = g.entry_node; let last: Record<string, unknown> = {};
  while (!g.terminal_nodes.includes(at)) {
    path.push(at);
    last = runNode(g.nodes.find(n => n.node_id === at)!.recipe!.replace('cmd:codex-mirror-', ''), d);
    at = g.edges.find(e => e.from === at)!.map[String(last.outcome)]!;
  }
  return { path: [...path, at], last };
};
const ready = { m1: { roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'] } };
test('relay leases are renewed before the codex push, also when there is no mirror target or the push fails', () => {
  let renewed = 0;
  const renewRelay = () => { renewed++; return [{ host: 'aws9', ok: true, action: 'renewed' }, { host: 'left', ok: false, gone: true, why: 'not-tailnet' }]; };
  expect(walk({ ...deps(ready), renewRelay }).path).toEqual(['relay-renew', 'targets', 'push', 'verify', 'relay-verify', 'done']);
  expect(walk({ ...deps({}), renewRelay }).path).toEqual(['relay-renew', 'targets', 'relay-verify', 'done']);
  expect(walk({ ...deps(ready, ['m1']), renewRelay }).path.at(-1)).toBe('failed');
  expect(renewed).toBe(3);
});
test('a lease that could not be renewed, or a renewal that gave no answer, fails the run and names the host', () => {
  const bad = walk({ ...deps(ready), renewRelay: () => [{ host: 'aws3', ok: false, why: 'transport-failed' }] });
  expect(bad.path.slice(-3)).toEqual(['relay-verify', 'autopsy', 'failed']);
  expect(bad.last).toMatchObject({ cls: 'relay-lease-not-renewed' });
  expect(walk({ ...deps(ready), renewRelay: () => relayRows('starting up\n', 'rc=1') }).path.at(-1)).toBe('failed');
  expect(relayRows('[warn] x\n[{"ok":false,"reason":"not-tailnet","target":"a"}]', '')).toEqual([{ host: 'a', ok: false, why: 'not-tailnet', gone: true }]);
});

// LEASE-LIST-DROPS-ENDED-SPOT — ten ended spots stayed in the lease allow list (12-23).
test('a machine that ended leaves every list of the lease policy before the renewal; one that runs, or is not in the fleet, stays', () => {
  const path = join(root, 'secret-lease-policy.json');
  const write = () => writeFileSync(path, JSON.stringify({ allowedConfigRoots: ['/x'], items: {
    key: { allowedHosts: ['m1', 'spot-old', 'spot-live', 'reused'], note: 'kept' }, relay: { allowedHosts: ['Spot-Old', 'spot-live'] }, odd: {} } }), { mode: 0o600 });
  write();
  const fleet = [{ host: 'spot-old', endedAt: '2026-12-22T00:00:00Z' }, { host: 'spot-live' }, { host: 'reused', endedAt: '2026-12-20T00:00:00Z' }, { host: 'reused' }];
  let listAtRenewal = '';
  const d = { ...deps({}), dropEnded: () => dropEndedLeaseHosts(path, endedHosts(fleet)), renewRelay: () => { listAtRenewal = readFileSync(path, 'utf8'); return []; } };
  expect(runNode('relay-renew', d)).toMatchObject({ outcome: 'ok', dropped: ['Spot-Old', 'spot-old'] });
  expect(JSON.parse(listAtRenewal)).toEqual({ allowedConfigRoots: ['/x'], items: { key: { allowedHosts: ['m1', 'spot-live', 'reused'], note: 'kept' }, relay: { allowedHosts: ['spot-live'] }, odd: {} } });
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(readdirSync(root).filter(f => f.endsWith('.tmp'))).toEqual([]);
  const before = statSync(path).mtimeMs;
  expect(runNode('relay-renew', d)).not.toHaveProperty('dropped');   // nothing left to do: the file is not written again
  expect(statSync(path).mtimeMs).toBe(before);
});
test('a fleet ledger or a list that cannot be read drops nothing, and the renewal still runs', () => {
  const path = join(root, 'secret-lease-policy.json');
  writeFileSync(path, '{ cut');
  let renewed = 0;
  const run = (dropEnded: () => string[]) => runNode('relay-renew', { ...deps({}), dropEnded, renewRelay: () => { renewed++; return []; } });
  expect(run(() => { throw new Error('fleet.json unreadable'); })).toMatchObject({ outcome: 'ok', dropError: 'fleet.json unreadable' });
  expect(run(() => dropEndedLeaseHosts(path, new Set(['a'])))).toHaveProperty('dropError');
  expect(readFileSync(path, 'utf8')).toBe('{ cut');
  expect(dropEndedLeaseHosts(join(root, 'none.json'), new Set(['a']))).toEqual([]);
  expect(renewed).toBe(2);
});
