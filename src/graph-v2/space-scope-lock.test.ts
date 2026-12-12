import { expect, test } from 'bun:test';
import { lowerV2PolicyKeysToManifest, type GraphV2PolicyIssue } from './policy-manifest.js';
import { applyCanvasEdit, readCanvasApplyHistory, rollbackCanvas } from './author/apply-history.js';
import { readSpacePolicyLock, readSpacePolicyLockHistory, setSpacePolicyLock, spaceLockIssuesForManifest, type SpacePolicyLock } from './space-scope-lock.js';

/** Lower the policy keys as the pipeline does (no lock inside the lowering), then apply the lock to the manifest. */
function lockIssues(input: { label: string; doc: Record<string, unknown>; hitlNodeIds?: string[] }, lock: SpacePolicyLock): GraphV2PolicyIssue[] {
  const errors: GraphV2PolicyIssue[] = [];
  const hitlNodeIds = input.hitlNodeIds ?? [];
  const manifest = lowerV2PolicyKeysToManifest({ label: input.label, graphId: input.label, purpose: input.label, doc: input.doc, hitlNodeIds, errors });
  return [...errors, ...spaceLockIssuesForManifest(input.label, lock, manifest, hitlNodeIds)];
}

for (const seed of ['alpha', 'beta', 'gamma']) {
  test(`seed ${seed}: locked hitl cannot be removed`, () => {
    const errors = lockIssues({ label: seed, doc: { policy: { hitl: [] } } }, { hitl: ['approval'] });
    expect(errors.some(issue => issue.path === `${seed}/policy/hitl`)).toBe(true);
  });
}

test('locked allow can narrow but not expand, and absent lock preserves output', () => {
  const base = { label: 'graph', graphId: 'graph', purpose: 'graph', hitlNodeIds: [], doc: { allow: { skills: ['safe', 'extra'] } } };
  const errors: GraphV2PolicyIssue[] = [];
  const ordinary = lowerV2PolicyKeysToManifest({ ...base, errors });
  expect(errors).toEqual([]);
  expect(lockIssues({ label: 'graph', doc: base.doc }, { allow: { skills: ['safe'] } }).map(issue => issue.path)).toEqual(['graph/allow/skills']);
  expect(lockIssues({ label: 'graph', doc: base.doc }, { allow: { skills: ['safe', 'extra'] } })).toEqual([]);
  // The lowering itself is untouched by a lock: the manifest is the same with or without one.
  expect(lowerV2PolicyKeysToManifest({ ...base, errors: [] })).toEqual(ordinary);
});

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishGraphTemplate } from '../self-implement/graph-template-publication.js';
import { publishGraphVersion, rollbackGraphVersion, loadGraphPublishPolicy, getActiveGraphVersion, readGraphPublishLedger } from '../graph-runner/graph-publish.js';

for (const seed of ['alpha', 'beta', 'gamma']) {
  test(`seed ${seed}: publish enforces the space lock`, () => {
    const root = mkdtempSync(join(tmpdir(), 'space-lock-'));
    try {
      const policy = loadGraphPublishPolicy();
      const dir = join(root, policy.ledgerSubdir);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'space-policy-lock.json'), JSON.stringify({ hitl: ['approval'], allow: { skills: ['safe'] } }));
      const graphFile = join(root, 'graph.yaml');
      writeFileSync(graphFile, `apiVersion: elanous.dev/graph/v2\ngraph: { id: ${seed}, version: 1.0.0, layer: flow, purpose: test }\nentry: start\nallow: { skills: [safe, extra] }\npolicy: { hitl: [] }\nnodes:\n  - { id: start, type: gate }\nedges:\n  - { from: start, on: outcome, map: { ok: done, failed: failed } }\nterminal: [done, failed]\n`);
      const lockFile = join(dir, 'space-policy-lock.json');
      for (const [lock, path] of [
        [{ hitl: ['approval'] }, '/policy/hitl'],
        [{ allow: { skills: ['safe'] } }, '/allow/skills'],
      ] as const) {
        writeFileSync(lockFile, JSON.stringify(lock));
        const result = publishGraphVersion({ root, graphFile });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.detail).toContain(path);
        expect(getActiveGraphVersion(seed, root)).toBeNull();
        expect(readGraphPublishLedger(root, seed)).toEqual([]);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('an empty skills allow list is unrestricted and cannot satisfy a skills lock', () => {
  const errors = lockIssues({ label: 'graph', doc: {} }, { allow: { skills: ['safe'] } });
  expect(errors.map(issue => issue.path)).toEqual(['graph/allow/skills']);
});

test('a lock in one publication root does not restrict another publication root', () => {
  const lockedRoot = mkdtempSync(join(tmpdir(), 'space-locked-'));
  const otherRoot = mkdtempSync(join(tmpdir(), 'space-other-'));
  try {
    const dir = join(lockedRoot, loadGraphPublishPolicy().ledgerSubdir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'space-policy-lock.json'), JSON.stringify({ allow: { skills: ['safe'] } }));
    const graphFile = join(otherRoot, 'graph.yaml');
    writeFileSync(graphFile, `apiVersion: elanous.dev/graph/v2\ngraph: { id: example, version: 1.0.0, layer: flow, purpose: test }\nentry: start\nallow: { skills: [safe, extra] }\nnodes:\n  - { id: start, type: gate }\nedges:\n  - { from: start, on: outcome, map: { ok: done, failed: failed } }\nterminal: [done, failed]\n`);
    expect(publishGraphVersion({ root: lockedRoot, graphFile }).ok).toBe(false);
    expect(publishGraphVersion({ root: otherRoot, graphFile }).ok).toBe(true);
    expect(getActiveGraphVersion('example', lockedRoot)).toBeNull();
    expect(getActiveGraphVersion('example', otherRoot)).not.toBeNull();
  } finally {
    rmSync(lockedRoot, { recursive: true, force: true });
    rmSync(otherRoot, { recursive: true, force: true });
  }
});

test('a malformed stored lock refuses publication', () => {
  const root = mkdtempSync(join(tmpdir(), 'space-lock-'));
  try {
    const dir = join(root, loadGraphPublishPolicy().ledgerSubdir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'space-policy-lock.json'), '{');
    const graphFile = join(root, 'graph.yaml');
    writeFileSync(graphFile, 'apiVersion: elanous.dev/graph/v2\ngraph: { id: example, version: 1.0.0 }\n');
    const result = publishGraphVersion({ root, graphFile });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('invalid_space_lock');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rollback refuses a previously published version that loosens the current lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'space-lock-'));
  try {
    const graphFile = join(root, 'graph.yaml');
    const source = (version: string) => `apiVersion: elanous.dev/graph/v2\ngraph: { id: example, version: ${version}, layer: flow, purpose: test }\nentry: start\nallow: { skills: [safe, extra] }\nnodes:\n  - { id: start, type: gate }\nedges:\n  - { from: start, on: outcome, map: { ok: done, failed: failed } }\nterminal: [done, failed]\n`;
    writeFileSync(graphFile, source('1.0.0'));
    expect(publishGraphVersion({ root, graphFile }).ok).toBe(true);
    writeFileSync(graphFile, source('2.0.0'));
    expect(publishGraphVersion({ root, graphFile }).ok).toBe(true);
    const dir = join(root, loadGraphPublishPolicy().ledgerSubdir);
    writeFileSync(join(dir, 'space-policy-lock.json'), JSON.stringify({ allow: { skills: ['safe'] } }));
    const result = rollbackGraphVersion({ root, graphId: 'example' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.detail).toContain('/allow/skills');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('template publication rejects a candidate loosening the stored space policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'space-template-'));
  try {
    const path = join(root, 'template.yaml');
    const source = (version: string) => `apiVersion: elanous.dev/graph/v2\ngraph: { id: example, version: ${version}, layer: unit, purpose: test }\ncap: L3\nsupervisors:\n  - { ref: "loop:steward@1", role: primary, scope: template, authority: [repair] }\nentry: start\nallow: { skills: [safe, extra] }\npolicy: { hitl: [] }\nnodes:\n  - { id: start, type: store, requires: store.read@1, with: { op: list, collection: test } }\nedges:\n  - { from: start, on: outcome, map: { ok: done } }\nterminal: [done]\n`;
    const before = source('1.0.0');
    writeFileSync(path, before);
    const dir = join(root, loadGraphPublishPolicy().ledgerSubdir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'space-policy-lock.json'), JSON.stringify({ hitl: ['approval'], allow: { skills: ['safe'] } }));
    const publish = () => publishGraphTemplate({ root, path, candidateSource: source('2.0.0'), reason: 'test', evidenceRunIds: ['run'], supervisorRef: 'loop:steward@1', policy: { maxAgeMs: 1 } });
    expect(publish).toThrow('/policy/hitl');
    expect(publish).toThrow('/allow/skills');
    writeFileSync(join(dir, 'space-policy-lock.json'), JSON.stringify({ hitl: ['approval'] }));
    expect(publish).toThrow('/policy/hitl');
    writeFileSync(join(dir, 'space-policy-lock.json'), JSON.stringify({ allow: { skills: ['safe'] } }));
    expect(publish).toThrow('/allow/skills');
    expect(readFileSync(path, 'utf8')).toBe(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an omitted capabilities list cannot bypass a space lock', () => {
  const errors = lockIssues({ label: 'graph', doc: {} }, { allow: { capabilities: ['store'] } });
  expect(errors.map(issue => issue.path)).toEqual(['graph/allow/capabilities']);
});

test('a concrete skill inside a locked wildcard narrows the allowed scope', () => {
  const errors = lockIssues({ label: 'graph', doc: { allow: { skills: ['team/read'] } } }, { allow: { skills: ['team/*'] } });
  expect(errors).toEqual([]);
});

test('empty skills are not a loosening when the locked skills already allow everything', () => {
  const errors = lockIssues({ label: 'graph', doc: {} }, { allow: { skills: ['*'] } });
  expect(errors).toEqual([]);
});

// ─── U1 ⊕ E1: the canvas apply path, and an admin unlock with history ─────────────────────────────────────────────

const guarded = (id: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: test }
entry: start
policy: { hitl: [approve] }
nodes:
  - { id: start, type: gate }
  - id: approve
    type: hitl
    hitl:
      options:
        - { key: y, exit: approved }
        - { key: N, exit: rejected, default: true }
edges:
  - { from: start, on: outcome, map: { ok: approve, failed: failed } }
  - { from: approve, on: outcome, map: { approved: done, rejected: failed } }
terminal: [done, failed]
`;
const loosened = (id: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: test }
entry: start
policy: { hitl: [] }
nodes:
  - { id: start, type: gate }
edges:
  - { from: start, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`;

for (const seed of ['alpha', 'beta', 'gamma']) {
  test(`U1 ⊕ E1 seed ${seed}: member diff removing a locked HITL is refused by apply; after an admin unlock it applies and history names the admin`, () => {
    const root = mkdtempSync(join(tmpdir(), 'space-lock-apply-'));
    try {
      const policy = loadGraphPublishPolicy();
      const store = join(root, policy.ledgerSubdir);
      const id = `space-${seed}`;
      const at = () => '2026-12-12T00:00:00.000Z';
      const admin = { id: `person:admin-${seed}`, role: 'admin' as const };
      const member = { id: `person:member-${seed}`, role: 'member' as const };
      expect(setSpacePolicyLock({ store, actor: admin, lock: { hitl: ['approve'] }, why: 'company keeps approvals', now: at }).ok).toBe(true);

      const refused = applyCanvasEdit({ baseYaml: guarded(id), nextYaml: loosened(id), by: member.id, why: 'drop approval' }, { root, policy, now: at });
      expect(refused.ok).toBe(false);
      if (!refused.ok && refused.error === 'checks_failed') expect(refused.issues.some(issue => issue.check === 'space-lock' && issue.path.endsWith('/policy/hitl'))).toBe(true);
      expect(getActiveGraphVersion(id, root, policy)).toBeNull();

      const memberUnlock = setSpacePolicyLock({ store, actor: member, lock: null, why: 'try', now: at });
      expect(memberUnlock.ok).toBe(false);
      expect(readSpacePolicyLockHistory(store).map(row => row.action)).toEqual(['lock']);

      expect(setSpacePolicyLock({ store, actor: admin, lock: null, why: 'approval no longer needed', now: at }).ok).toBe(true);
      const applied = applyCanvasEdit({ baseYaml: guarded(id), nextYaml: loosened(id), by: member.id, why: 'drop approval' }, { root, policy, now: at });
      expect(applied.ok).toBe(true);
      const history = readSpacePolicyLockHistory(store);
      expect(history.map(row => [row.action, row.by])).toEqual([['lock', admin.id], ['unlock', admin.id]]);
      expect(history[1]?.before).toEqual({ hitl: ['approve'] });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

// ─── E1 operational door: `eln graph space-lock` (the operator console) ⊕ state/history agree on failure ──────────

import { Command } from 'commander';
import { registerGraphCommands } from '../graph-runner/graph-cli.js';
import { appendFileSync, chmodSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { spacePolicyLockPath } from './space-scope-lock.js';

async function cli(root: string, args: string[]): Promise<{ code: number; json: Record<string, unknown> }> {
  const program = new Command().exitOverride();
  registerGraphCommands(program, { root });
  const chunks: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  const prior = process.exitCode;
  process.exitCode = 0;
  (process.stdout as { write: unknown }).write = (chunk: string | Uint8Array, done?: (error?: Error | null) => void) => { chunks.push(String(chunk)); done?.(null); return true; };
  try { await program.parseAsync(['node', 'eln', 'graph', 'space-lock', ...args, '--json']); }
  finally { (process.stdout as { write: unknown }).write = write; }
  const code = Number(process.exitCode ?? 0);
  process.exitCode = prior ?? 0;
  return { code, json: JSON.parse(chunks.join('').trim().split('\n').pop() ?? '{}') as Record<string, unknown> };
}

for (const seed of ['alpha', 'beta']) {
  test(`E1 seed ${seed}: admin locks and unlocks through «eln graph space-lock»; the same member edit then applies and history names the admin`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'space-lock-cli-'));
    try {
      const policy = loadGraphPublishPolicy();
      const id = `space-cli-${seed}`;
      const admin = `person:admin-${seed}`;
      const member = `person:member-${seed}`;
      expect((await cli(root, ['set', '--hitl', 'approve', '--by', admin, '--why', 'company keeps approvals'])).code).toBe(0);
      expect((await cli(root, ['show'])).json.lock).toEqual({ hitl: ['approve'] });

      const refused = applyCanvasEdit({ baseYaml: guarded(id), nextYaml: loosened(id), by: member, why: 'drop approval' }, { root, policy });
      expect(refused.ok).toBe(false);

      const noWho = await cli(root, ['clear', '--why', 'no admin named']);
      expect(noWho.code).toBe(1);
      expect(noWho.json.error).toBe('missing_by_or_why');

      expect((await cli(root, ['clear', '--by', admin, '--why', 'approval no longer needed'])).code).toBe(0);
      expect((await cli(root, ['show'])).json.lock).toBeNull();
      const applied = applyCanvasEdit({ baseYaml: guarded(id), nextYaml: loosened(id), by: member, why: 'drop approval' }, { root, policy });
      expect(applied.ok).toBe(true);
      const rows = (await cli(root, ['history'])).json.rows as Array<{ action: string; by: string }>;
      expect(rows.map(r => [r.action, r.by])).toEqual([['lock', admin], ['unlock', admin]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

// ─── train review r3 scenes: interrupted commit · history write failure · parallel admins · lock⇄publish race · first repair ─

const THIS_DIR = import.meta.dir;
const lockRow = (action: 'lock' | 'unlock', by: string, before: SpacePolicyLock | null, after: SpacePolicyLock | null) =>
  ({ action, by, before, after, why: 'interrupted', at: '2026-12-12T00:00:00.000Z' });

test('lock-history-interrupted-commit: a change that died after moving the lock keeps its row; one that died before is dropped', () => {
  const root = mkdtempSync(join(tmpdir(), 'space-lock-wal-'));
  const store = join(root, 'store');
  try {
    const admin = { id: 'person:admin', role: 'admin' as const };
    expect(setSpacePolicyLock({ store, actor: admin, lock: { hitl: ['approve'] }, why: 'lock' }).ok).toBe(true);
    const pending = join(store, 'space-policy-lock.history.jsonl.pending');
    // Died after the move: the lock is gone (unlock happened), the row was only in the intent file.
    rmSync(spacePolicyLockPath(store));
    writeFileSync(pending, JSON.stringify(lockRow('unlock', 'person:admin-2', { hitl: ['approve'] }, null)));
    expect(readSpacePolicyLockHistory(store).map(r => [r.action, r.by])).toEqual([['lock', 'person:admin'], ['unlock', 'person:admin-2']]);
    expect(existsSync(pending)).toBe(false);
    // Died before the move: the intent says «lock», the lock file still says unlocked → the row never happened.
    writeFileSync(pending, JSON.stringify(lockRow('lock', 'person:admin-3', null, { hitl: ['x'] })));
    expect(readSpacePolicyLockHistory(store).map(r => r.by)).toEqual(['person:admin', 'person:admin-2']);
    // The next change settles first, then adds exactly its own row.
    writeFileSync(pending, JSON.stringify(lockRow('lock', 'person:admin-3', null, { hitl: ['x'] })));
    expect(setSpacePolicyLock({ store, actor: admin, lock: { hitl: ['y'] }, why: 'again' }).ok).toBe(true);
    expect(readSpacePolicyLockHistory(store).map(r => r.action)).toEqual(['lock', 'unlock', 'lock']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lock-history-interrupted-commit (real process): a writer killed after the move, or mid-row, leaves lock and history agreeing after restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'space-lock-kill-'));
  const store = join(root, 'store');
  try {
    const admin = { id: 'person:admin', role: 'admin' as const };
    expect(setSpacePolicyLock({ store, actor: admin, lock: { hitl: ['approve'] }, why: 'lock' }).ok).toBe(true);
    // 1. killed right after the lock moved (unlock), before the row.
    const killedAfterMove = Bun.spawn([process.execPath, childScript(root, `setSpacePolicyLock({ store: ${JSON.stringify(store)}, actor: { id: 'person:admin-2', role: 'admin' }, lock: null, why: 'unlock', faults: { afterMove: () => process.exit(9) } });`)], { stdout: 'ignore', stderr: 'pipe' });
    const code1 = await killedAfterMove.exited;
    if (code1 !== 9) console.error('child stderr:', await new Response(killedAfterMove.stderr).text());
    expect(code1).toBe(9);
    expect(existsSync(spacePolicyLockPath(store))).toBe(false);
    expect(readSpacePolicyLockHistory(store).map(r => [r.action, r.by])).toEqual([['lock', 'person:admin'], ['unlock', 'person:admin-2']]);
    // 2. killed after writing half of the row (torn line), lock already moved (lock again).
    const torn = Bun.spawn([process.execPath, childScript(root, `
      import { appendFileSync } from 'node:fs';
      setSpacePolicyLock({ store: ${JSON.stringify(store)}, actor: { id: 'person:admin-3', role: 'admin' }, lock: { hitl: ['x'] }, why: 'relock',
        faults: { appendHistory: (p: string, line: string) => { appendFileSync(p, line.slice(0, 20)); process.exit(9); } } });`)], { stdout: 'ignore', stderr: 'pipe' });
    expect(await torn.exited).toBe(9);
    const rows = readSpacePolicyLockHistory(store);
    expect(rows.map(r => [r.action, r.by])).toEqual([['lock', 'person:admin'], ['unlock', 'person:admin-2'], ['lock', 'person:admin-3']]);
    expect(readFileSync(join(store, 'space-policy-lock.history.jsonl'), 'utf8').split('\n').filter(Boolean).every(l => { try { JSON.parse(l); return true; } catch { return false; } })).toBe(true);
    expect(JSON.parse(readFileSync(spacePolicyLockPath(store), 'utf8'))).toEqual({ hitl: ['x'] });
    // 3. killed after the intent, before the move: the change never happened.
    const killedBeforeMove = Bun.spawn([process.execPath, childScript(root, `setSpacePolicyLock({ store: ${JSON.stringify(store)}, actor: { id: 'person:admin-4', role: 'admin' }, lock: null, why: 'unlock', faults: { afterIntent: () => process.exit(9) } });`)], { stdout: 'ignore', stderr: 'pipe' });
    expect(await killedBeforeMove.exited).toBe(9);
    expect(readSpacePolicyLockHistory(store).map(r => r.by)).toEqual(['person:admin', 'person:admin-2', 'person:admin-3']);
    expect(JSON.parse(readFileSync(spacePolicyLockPath(store), 'utf8'))).toEqual({ hitl: ['x'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('a torn history write in-process is cut back and the lock restored', () => {
  const root = mkdtempSync(join(tmpdir(), 'space-lock-torn-'));
  const store = join(root, 'store');
  try {
    const admin = { id: 'person:admin', role: 'admin' as const };
    expect(setSpacePolicyLock({ store, actor: admin, lock: { hitl: ['approve'] }, why: 'lock' }).ok).toBe(true);
    const tornWrite = (path: string, line: string) => { appendFileSync(path, line.slice(0, 10)); throw new Error('disk full'); };
    expect(() => setSpacePolicyLock({ store, actor: admin, lock: null, why: 'unlock', faults: { appendHistory: tornWrite } })).toThrow('disk full');
    expect(readFileSync(join(store, 'space-policy-lock.history.jsonl'), 'utf8').endsWith('\n')).toBe(true);
    expect(readSpacePolicyLockHistory(store).map(r => r.action)).toEqual(['lock']);
    expect(JSON.parse(readFileSync(spacePolicyLockPath(store), 'utf8'))).toEqual({ hitl: ['approve'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a dangling lock file is not treated as an absent lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'space-lock-'));
  try {
    const lock = join(root, 'space-policy-lock.json');
    expect(readSpacePolicyLock(lock)).toBeUndefined();
    symlinkSync(join(root, 'missing'), lock);
    expect(() => readSpacePolicyLock(lock)).toThrow();
    const store = join(root, loadGraphPublishPolicy().ledgerSubdir);
    mkdirSync(store, { recursive: true });
    symlinkSync(join(root, 'missing'), join(store, 'space-policy-lock.json'));
    const graphFile = join(root, 'graph.yaml');
    writeFileSync(graphFile, loosened('example'));
    const result = publishGraphVersion({ root, graphFile });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('invalid_space_lock');
    expect(getActiveGraphVersion('example', root)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('first-canvas-repair: when the repaired next cannot be stored, its row is taken back and nothing is active', () => {
  if (process.getuid?.() === 0) return;
  const root = mkdtempSync(join(tmpdir(), 'space-lock-first-fail-'));
  const policy = loadGraphPublishPolicy();
  const snapDir = join(root, policy.ledgerSubdir, policy.snapshotsSubdir, 'repair-fail');
  try {
    const store = join(root, policy.ledgerSubdir);
    expect(setSpacePolicyLock({ store, actor: { id: 'person:admin', role: 'admin' }, lock: { hitl: ['approve'] }, why: 'lock' }).ok).toBe(true);
    mkdirSync(snapDir, { recursive: true });
    chmodSync(snapDir, 0o555);
    const applied = applyCanvasEdit({ baseYaml: loosened('repair-fail'), nextYaml: guarded('repair-fail'), by: 'person:member', why: 'repair' }, { root, policy });
    expect(applied.ok).toBe(false);
    expect(getActiveGraphVersion('repair-fail', root, policy)).toBeNull();
    expect(readCanvasApplyHistory('repair-fail', { root, policy })).toEqual([]);
  } finally { try { chmodSync(snapDir, 0o755); } catch { /* gone */ } rmSync(root, { recursive: true, force: true }); }
});

test('space-lock-history-write-failure: when the row cannot be written the lock is put back — lock and history agree', () => {
  if (process.getuid?.() === 0) return; // root ignores file permissions
  const root = mkdtempSync(join(tmpdir(), 'space-lock-fail-'));
  const store = join(root, 'store');
  const history = join(store, 'space-policy-lock.history.jsonl');
  try {
    const admin = { id: 'person:admin', role: 'admin' as const };
    expect(setSpacePolicyLock({ store, actor: admin, lock: { hitl: ['approve'] }, why: 'lock' }).ok).toBe(true);
    chmodSync(history, 0o444);
    expect(() => setSpacePolicyLock({ store, actor: admin, lock: null, why: 'unlock' })).toThrow();
    chmodSync(history, 0o644);
    expect(readSpacePolicyLockHistory(store).map(r => r.action)).toEqual(['lock']);
    expect(JSON.parse(readFileSync(spacePolicyLockPath(store), 'utf8'))).toEqual({ hitl: ['approve'] });
    expect(existsSync(join(store, 'space-policy-lock.history.jsonl.pending'))).toBe(false);
    expect(setSpacePolicyLock({ store, actor: admin, lock: null, why: 'unlock' }).ok).toBe(true);
    expect(readSpacePolicyLockHistory(store).map(r => r.action)).toEqual(['lock', 'unlock']);
  } finally { try { chmodSync(history, 0o644); } catch { /* gone */ } rmSync(root, { recursive: true, force: true }); }
});

function childScript(root: string, body: string): string {
  const file = join(root, `child-${Math.random().toString(36).slice(2)}.ts`);
  writeFileSync(file, `import { setSpacePolicyLock, withSpacePolicyLockMutex } from ${JSON.stringify(join(THIS_DIR, 'space-scope-lock.ts'))};\n${body}\n`);
  return file;
}

test('space-lock-parallel-admin: two admins changing the lock at once — final lock = the last history row, no temp left', async () => {
  const root = mkdtempSync(join(tmpdir(), 'space-lock-par-'));
  const store = join(root, 'store');
  try {
    const body = (who: string) => `for (let i = 0; i < 12; i++) setSpacePolicyLock({ store: ${JSON.stringify(store)}, actor: { id: '${who}', role: 'admin' }, lock: i % 2 ? null : { hitl: ['${who}-' + 'x'] }, why: 'p' + i });`;
    const kids = ['person:a', 'person:b'].map(who => Bun.spawn([process.execPath, childScript(root, body(who))], { stdout: 'ignore', stderr: 'pipe' }));
    const codes = await Promise.all(kids.map(k => k.exited));
    expect(codes).toEqual([0, 0]);
    const rows = readSpacePolicyLockHistory(store);
    expect(rows.length).toBe(24);
    const current = existsSync(spacePolicyLockPath(store)) ? JSON.parse(readFileSync(spacePolicyLockPath(store), 'utf8')) : null;
    expect(current).toEqual(rows[rows.length - 1]!.after);
    // Every row's «before» is the row before's «after» — no change was lost between two writers.
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.before).toEqual(rows[i - 1]!.after);
    expect(readdirSync(store).filter(f => f.endsWith('.tmp') || f.endsWith('.pending'))).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('lock-publish-race: a publish that starts while a lock change is in flight is checked against the new lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'space-lock-race-'));
  try {
    const policy = loadGraphPublishPolicy();
    const store = join(root, policy.ledgerSubdir);
    const ready = join(root, 'held');
    // The child holds the store mutex, signals, waits, then tightens the lock (what setSpacePolicyLock does inside it).
    const child = Bun.spawn([process.execPath, childScript(root, `
      import { writeFileSync } from 'node:fs';
      withSpacePolicyLockMutex(${JSON.stringify(store)}, () => {
        writeFileSync(${JSON.stringify(ready)}, '1');
        const until = Date.now() + 700; while (Date.now() < until) { /* hold */ }
        writeFileSync(${JSON.stringify(join(store, 'space-policy-lock.json'))}, JSON.stringify({ hitl: ['approve'] }));
      });`)], { stdout: 'ignore', stderr: 'pipe' });
    const start = Date.now();
    while (!existsSync(ready) && Date.now() - start < 20_000) await Bun.sleep(20);
    expect(existsSync(ready)).toBe(true);
    const file = join(root, 'loose.yaml');
    writeFileSync(file, loosened('race'));
    const published = publishGraphVersion({ graphFile: file, root, policy });
    expect(await child.exited).toBe(0);
    expect(published.ok).toBe(false);
    expect(getActiveGraphVersion('race', root, policy)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('first-canvas-repair: the first edit of an unpublished graph whose base breaks the lock still applies the compliant next', () => {
  const root = mkdtempSync(join(tmpdir(), 'space-lock-first-'));
  try {
    const policy = loadGraphPublishPolicy();
    const store = join(root, policy.ledgerSubdir);
    const admin = { id: 'person:admin', role: 'admin' as const };
    expect(setSpacePolicyLock({ store, actor: admin, lock: { hitl: ['approve'] }, why: 'company keeps approvals' }).ok).toBe(true);
    const applied = applyCanvasEdit({ baseYaml: loosened('repair'), nextYaml: guarded('repair'), by: 'person:member', why: 'add the approval back' }, { root, policy });
    expect(applied.ok).toBe(true);
    if (!applied.ok || !applied.changed) throw new Error('expected a new version');
    expect(getActiveGraphVersion('repair', root, policy)?.activeVersion).toBe(applied.hash);
    expect(applied.row.rollback.command.startsWith('none')).toBe(true);
    // Going back into the violation is refused — the base was never stored.
    expect(rollbackCanvas('repair', { row: applied.row.seq }, { by: 'person:member', why: 'undo' }, { root, policy }).ok).toBe(false);
    expect(getActiveGraphVersion('repair', root, policy)?.activeVersion).toBe(applied.hash);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
