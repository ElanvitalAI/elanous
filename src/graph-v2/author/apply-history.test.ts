// CANVAS-EDIT-DIFF proof (universe ops-synthetic): C1 apply = new version ⊕ ledger row · E1 run pinned · U1 three applies → rollback to v2.
import { afterEach, describe, expect, test } from 'bun:test';
import { debug, type DebugEvent } from '../../debug/log.js';
import { OWNER_SAVE_CHECKS } from './owner-save-check.js';

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { getActiveGraphVersion, loadGraphPublishPolicy, readGraphPublishLedger } from '../../graph-runner/graph-publish.js';
import { decideGraphApproval, runGraph } from '../../graph-runner/runner.js';
import { simCli } from '../../ux-sim/in-process-cli.js';
import {
  DEFAULT_APPLY_CHECKS,
  applyCanvasEdit,
  applyV2Diff,
  diffGraphV2,
  graphV2VersionHash,
  pinActiveGraph,
  readCanvasApplyHistory,
  rollbackCanvas,
  weaveApplyKpis,
  type ApplyCheck,
} from './apply-history.js';

const policy = loadGraphPublishPolicy();
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });
function freshRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'canvas-apply-'));
  roots.push(root);
  return root;
}

interface Model { readonly id: string; readonly purpose: string; readonly nodes: readonly string[]; readonly failTo: Readonly<Record<string, 'failed' | 'done'>> }

/** A chain of gate nodes: each node's ok → next (last → done), failed → failTo. Always lowers cleanly. */
function docOf(m: Model): Record<string, unknown> {
  return {
    apiVersion: 'elanous.dev/graph/v2',
    graph: { id: m.id, version: '1.0.0', layer: 'flow', purpose: m.purpose },
    entry: m.nodes[0],
    nodes: m.nodes.map((id) => ({ id, type: 'gate' })),
    edges: m.nodes.map((id, i) => ({ from: id, on: 'outcome', map: { ok: m.nodes[i + 1] ?? 'done', failed: m.failTo[id] ?? 'failed' } })),
    terminal: ['done', 'failed'],
  };
}
const yamlOf = (m: Model): string => stringifyYaml(docOf(m));

const tick = (() => { let n = 0; return () => new Date(Date.UTC(2026, 11, 11, 0, 0, n++)).toISOString(); })();

describe('CANVAS-EDIT-DIFF — v2 diff', () => {
  test('diff round-trips: apply(base, diff(base, next)) equals next (node add · remove · edge change · reorder)', () => {
    const base = docOf({ id: 'g', purpose: 'p', nodes: ['a', 'b', 'c'], failTo: {} });
    const next = docOf({ id: 'g', purpose: 'p2', nodes: ['a', 'x', 'c'], failTo: { a: 'done' } });
    const diff = diffGraphV2(base, next);
    expect(diff.format).toBe('graph-v2-diff@1');
    expect(diff.ops.some((op) => op.op === 'remove')).toBe(true);
    expect(diff.ops.some((op) => op.op === 'add')).toBe(true);
    expect(applyV2Diff(base, diff)).toEqual(next);
    const reordered = docOf({ id: 'g', purpose: 'p', nodes: ['a', 'c', 'b'], failTo: {} });
    expect(applyV2Diff(base, diffGraphV2(base, reordered))).toEqual(reordered);
    expect(diffGraphV2(base, base).ops).toHaveLength(0);
  });
});

describe('CANVAS-EDIT-DIFF — apply ⊕ history ⊕ rollback', () => {
  test('WEAVE-UNDO-SAYS: an owner cannot restore a stored version containing refused words', () => {
    const root = freshRoot();
    const safe = yamlOf({ id: 'guard', purpose: 'safe', nodes: ['a'], failTo: {} });
    const unsafeDoc = docOf({ id: 'guard', purpose: 'old', nodes: ['a'], failTo: {} });
    (unsafeDoc.nodes as Array<Record<string, unknown>>)[0]!.with = { command: 'whoami' };
    const unsafe = stringifyYaml(unsafeDoc);
    const saved = applyCanvasEdit({ baseYaml: unsafe, nextYaml: safe, by: 'operator', why: 'repair' }, { root, policy });
    expect(saved.ok && saved.changed).toBe(true);
    if (!saved.ok || !saved.changed) throw new Error('save failed');
    const refused = rollbackCanvas('guard', { row: saved.row.seq }, { by: 'window', why: 'undo' }, { root, policy, checks: OWNER_SAVE_CHECKS });
    expect(refused).toMatchObject({ ok: false, error: 'checks_failed' });
    expect(pinActiveGraph('guard', { root, policy })?.hash).toBe(saved.hash);
    expect(rollbackCanvas('other', { row: saved.row.seq }, { by: 'window', why: 'undo' }, { root, policy, checks: OWNER_SAVE_CHECKS })).toMatchObject({ ok: false, error: 'row_unknown' });
  });
  test('C1: apply = one new version hash ⊕ one ledger row with who/what/why/rollback; the CLI store sees it', () => {
    const root = freshRoot();
    const v1 = yamlOf({ id: 'feed', purpose: 'digest', nodes: ['start'], failTo: {} });
    const v2 = yamlOf({ id: 'feed', purpose: 'digest', nodes: ['start', 'summarize'], failTo: {} });
    const r = applyCanvasEdit({ baseYaml: v1, nextYaml: v2, by: 'person:owner', why: 'add a summarize step' }, { root, policy, now: tick });
    expect(r.ok && r.changed).toBe(true);
    if (!r.ok || !r.changed) throw new Error('apply failed');
    const h1 = graphV2VersionHash(v1, 'feed');
    const h2 = graphV2VersionHash(v2, 'feed');
    expect(h1.ok && h2.ok).toBe(true);
    if (!h1.ok || !h2.ok) throw new Error('hash');
    expect(r.hash).toBe(h2.hash);
    expect(r.row).toMatchObject({ seq: 1, action: 'apply', fromHash: h1.hash, toHash: h2.hash, by: 'person:owner', why: 'add a summarize step' });
    expect(r.row.what).toContain('add nodes[id=summarize]');
    expect(r.row.rollback.command).toBe(`eln graph rollback feed --to ${h1.hash}`);
    expect(applyV2Diff(parseYaml(v1), r.row.diff)).toEqual(parseYaml(v2));
    expect(getActiveGraphVersion('feed', root, policy)?.activeVersion).toBe(h2.hash);
    expect(readCanvasApplyHistory('feed', { root, policy })).toHaveLength(1);
    // the publish ledger (eln graph active) records base seed + apply
    expect(readGraphPublishLedger(root, 'feed', policy).map((e) => e.version)).toEqual([h1.hash, h2.hash]);
  });

  test('coordinates-only edit (layout side file) and formatting-only edit keep the version hash — no new version, no row', () => {
    const root = freshRoot();
    const v1 = yamlOf({ id: 'lay', purpose: 'p', nodes: ['a', 'b'], failTo: {} });
    const v2 = yamlOf({ id: 'lay', purpose: 'p', nodes: ['a', 'b', 'c'], failTo: {} });
    const applied = applyCanvasEdit({ baseYaml: v1, nextYaml: v2, by: 'p', why: 'w' }, { root, policy, now: tick });
    expect(applied.ok && applied.changed).toBe(true);
    const moved = applyCanvasEdit({ baseYaml: v2, nextYaml: v2, by: 'p', why: 'drag node (coordinates live in <graph>.layout.yaml)' }, { root, policy, now: tick });
    expect(moved).toMatchObject({ ok: true, changed: false, reason: 'same-version' });
    const reformatted = `# a comment the canvas wrote\n${stringifyYaml(parseYaml(v2), { indent: 4 })}`;
    const fmt = applyCanvasEdit({ baseYaml: v2, nextYaml: reformatted, by: 'p', why: 'reformat' }, { root, policy, now: tick });
    expect(fmt).toMatchObject({ ok: true, changed: false });
    expect(readCanvasApplyHistory('lay', { root, policy })).toHaveLength(1);
    expect(Object.keys(getActiveGraphVersion('lay', root, policy)!.versions)).toHaveLength(2);
  });

  test('U1: synthetic three applies then rollback to v2 → active hash equals v2', () => {
    const root = freshRoot();
    const m1: Model = { id: 'u1', purpose: 'p', nodes: ['start'], failTo: {} };
    const m2: Model = { ...m1, nodes: ['start', 'fetch'] };
    const m3: Model = { ...m2, failTo: { fetch: 'done' } };
    const m4: Model = { ...m3, nodes: ['start', 'fetch', 'send'] };
    const docs = [m1, m2, m3, m4].map(yamlOf);
    for (let i = 1; i < docs.length; i++) {
      const r = applyCanvasEdit({ baseYaml: docs[i - 1], nextYaml: docs[i], by: 'synthetic', why: `apply ${i}` }, { root, policy, now: tick });
      expect(r.ok && r.changed).toBe(true);
    }
    const v2 = graphV2VersionHash(docs[1], 'u1');
    if (!v2.ok) throw new Error('hash');
    const rb = rollbackCanvas('u1', v2.hash, { by: 'synthetic', why: 'back to v2' }, { root, policy, now: tick });
    expect(rb.ok && rb.changed).toBe(true);
    expect(getActiveGraphVersion('u1', root, policy)?.activeVersion).toBe(v2.hash);
    const pinned = pinActiveGraph('u1', { root, policy });
    const rehash = graphV2VersionHash(pinned!.yaml, 'u1');
    expect(rehash.ok && rehash.hash).toBe(v2.hash);
    const history = readCanvasApplyHistory('u1', { root, policy });
    expect(history.map((h) => h.action)).toEqual(['apply', 'apply', 'apply', 'rollback']);
    expect(history[3].toHash).toBe(v2.hash);
    // the rollback row itself can be rolled back
    const undo = rollbackCanvas('u1', { row: 4 }, { by: 'synthetic', why: 'undo rollback' }, { root, policy, now: tick });
    expect(undo.ok && undo.hash).toBe(history[2].toHash);
  });

  test('E1: apply while a real runGraph run is in flight → the run finishes on the old hash', async () => {
    const root = freshRoot();
    const hitl = (purpose: string, extra = '') => `apiVersion: elanous.dev/graph/v2
graph: { id: e1run, version: 1.0.0, layer: flow, purpose: ${purpose} }
entry: approve
nodes:
  - id: approve
    type: hitl
    hitl:
      options:
        - { key: y, exit: ok }
        - { key: N, exit: dismiss, default: true }
${extra}edges:
  - { from: approve, on: outcome, map: { ok: done, dismiss: failed } }
terminal: [done, failed]
`;
    const v0 = hitl('seed');
    const v1 = hitl('pin');
    const v2 = hitl('pin', '  - id: extra\n    type: gate\n').replace('ok: done', 'ok: extra').replace('terminal:', '  - { from: extra, on: outcome, map: { ok: done, failed: failed } }\nterminal:');
    expect(applyCanvasEdit({ baseYaml: v0, nextYaml: v1, by: 'p', why: 'w' }, { root, policy, now: tick }).ok).toBe(true);
    // the run starts on the active version and parks at the approval (in flight)
    const pin = pinActiveGraph('e1run', { root, policy })!;
    const runs = join(root, 'runs');
    const started = await runGraph(pin.snapshotPath, { runId: 'r1', quiet: true, deps: { root: runs } });
    expect(started.status).toBe('awaiting-approval');
    expect(started.graphExtensionLedger?.graphHash).toBe(pin.hash);
    // the person applies an edit while the run waits
    const mid = applyCanvasEdit({ baseYaml: v1, nextYaml: v2, by: 'p', why: 'edit during run' }, { root, policy, now: tick });
    expect(mid.ok && mid.changed).toBe(true);
    if (!mid.ok || !mid.changed) throw new Error('apply');
    expect(mid.hash).not.toBe(pin.hash);
    // the run resumes and finishes — on the hash it started with, along the old path
    decideGraphApproval('e1run', 'r1', 'approved', 'sim', runs);
    const finished = await runGraph(pin.snapshotPath, { resumeRunId: 'r1', quiet: true, deps: { root: runs } });
    expect(finished.graphExtensionLedger?.graphHash).toBe(pin.hash);
    expect([...finished.path]).toEqual(['approve', 'done']);
    // a run that starts now gets the new version
    const fresh = await runGraph(pinActiveGraph('e1run', { root, policy })!.snapshotPath, { runId: 'r2', quiet: true, deps: { root: runs } });
    expect(fresh.graphExtensionLedger?.graphHash).toBe(mid.hash);
  });

  test('history write cannot fail silently: no apply_history_file → refused before any version change', () => {
    const root = freshRoot();
    const { applyHistoryFile: _drop, ...bare } = policy;
    const v1 = yamlOf({ id: 'atom', purpose: 'p', nodes: ['a'], failTo: {} });
    const v2 = yamlOf({ id: 'atom', purpose: 'p', nodes: ['a', 'b'], failTo: {} });
    const r = applyCanvasEdit({ baseYaml: v1, nextYaml: v2, by: 'p', why: 'w' }, { root, policy: bare });
    expect(!r.ok && r.error).toBe('policy_invalid');
    expect(getActiveGraphVersion('atom', root, policy)).toBeNull();
  });

  test('two processes applying on the same base: exactly one wins, the other is stale; row seq stays unique', async () => {
    const root = freshRoot();
    const v1 = yamlOf({ id: 'race', purpose: 'p', nodes: ['a'], failTo: {} });
    expect(applyCanvasEdit({ baseYaml: v1, nextYaml: yamlOf({ id: 'race', purpose: 'p', nodes: ['a', 'b'], failTo: {} }), by: 'p', why: 'seed' }, { root, policy }).ok).toBe(true);
    const base = yamlOf({ id: 'race', purpose: 'p', nodes: ['a', 'b'], failTo: {} });
    const script = join(root, 'race.ts');
    writeFileSync(script, `import { applyCanvasEdit } from ${JSON.stringify(join(import.meta.dir, 'apply-history.ts'))};
const [root, base, next] = [process.argv[2], await Bun.file(process.argv[3]).text(), await Bun.file(process.argv[4]).text()];
const r = applyCanvasEdit({ baseYaml: base, nextYaml: next, by: 'racer', why: 'race' }, { root });
console.log(JSON.stringify({ ok: r.ok, error: r.ok ? null : r.error }));
`);
    writeFileSync(join(root, 'base.yaml'), base);
    const procs = ['c', 'd'].map((extra) => {
      const nextPath = join(root, `next-${extra}.yaml`);
      writeFileSync(nextPath, yamlOf({ id: 'race', purpose: 'p', nodes: ['a', 'b', extra], failTo: {} }));
      return Bun.spawn(['bun', script, root, join(root, 'base.yaml'), nextPath], { stdout: 'pipe', stderr: 'pipe' });
    });
    const outs = await Promise.all(procs.map(async (p) => { await p.exited; return JSON.parse((await new Response(p.stdout).text()).trim().split('\n').at(-1)!) as { ok: boolean; error: string | null }; }));
    expect(outs.filter((o) => o.ok)).toHaveLength(1);
    expect(outs.filter((o) => o.error === 'stale_base')).toHaveLength(1);
    const seqs = readCanvasApplyHistory('race', { root, policy }).map((r) => r.seq);
    expect(seqs).toEqual([1, 2]);
  });

  test('`eln graph rollback` (CLI) of a canvas-edited graph goes through the same gate and leaves a history row', async () => {
    const root = freshRoot();
    const v1 = yamlOf({ id: 'cli', purpose: 'p', nodes: ['a'], failTo: {} });
    const v2 = yamlOf({ id: 'cli', purpose: 'p', nodes: ['a', 'b'], failTo: {} });
    const r = applyCanvasEdit({ baseYaml: v1, nextYaml: v2, by: 'p', why: 'w' }, { root: join(root, 'state'), policy, now: tick });
    if (!r.ok || !r.changed) throw new Error('apply');
    const cli = await simCli(['graph', 'rollback', 'cli', '--actor', 'cli-user', '--reason', 'manual', '--json'],
      { allowPaths: [['graph', 'rollback']], stateRoot: join(root, 'state') });
    expect(cli.exitCode).toBe(0);
    expect(JSON.parse(cli.stdout.trim().split('\n').at(-1)!)).toMatchObject({ ok: true, changed: true, hash: r.row.fromHash });
    const rows = readCanvasApplyHistory('cli', { root: join(root, 'state'), policy });
    expect(rows.at(-1)).toMatchObject({ seq: 2, action: 'rollback', fromHash: r.hash, toHash: r.row.fromHash, by: 'cli-user', why: 'manual' });
  }, 60_000);

  test('a no-op edit on a stale base is stale, not success', () => {
    const root = freshRoot();
    const v1 = yamlOf({ id: 'noop', purpose: 'p', nodes: ['a'], failTo: {} });
    const v2 = yamlOf({ id: 'noop', purpose: 'p', nodes: ['a', 'b'], failTo: {} });
    expect(applyCanvasEdit({ baseYaml: v1, nextYaml: v2, by: 'p', why: 'w' }, { root, policy }).ok).toBe(true);
    const stale = applyCanvasEdit({ baseYaml: v1, nextYaml: v1, by: 'p', why: 'old tab' }, { root, policy });
    expect(!stale.ok && stale.error).toBe('stale_base');
  });

  test('checks hook: default = schema ⊕ lowering; a plugged-in check refuses; a stale base is refused', () => {
    const root = freshRoot();
    expect(DEFAULT_APPLY_CHECKS.map((c) => c.id)).toEqual(['schema', 'lower']);
    const v1 = yamlOf({ id: 'chk', purpose: 'p', nodes: ['a'], failTo: {} });
    const broken = v1.replace('entry: a', 'entry: nowhere');
    const bad = applyCanvasEdit({ baseYaml: v1, nextYaml: broken, by: 'p', why: 'w' }, { root, policy });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toBe('checks_failed');
    const v2 = yamlOf({ id: 'chk', purpose: 'p', nodes: ['a', 'b'], failTo: {} });
    const noNewNodes: ApplyCheck = { id: 'scope', run: (ctx) => ctx.diff.ops.filter((o) => o.op === 'add').map(() => ({ check: 'scope', path: 'nodes', message: 'out of scope' })) };
    const refused = applyCanvasEdit({ baseYaml: v1, nextYaml: v2, by: 'p', why: 'w' }, { root, policy, checks: [...DEFAULT_APPLY_CHECKS, noNewNodes] });
    expect(!refused.ok && refused.error).toBe('checks_failed');
    expect(existsSync(join(root, policy.ledgerSubdir, policy.applyHistoryFile!))).toBe(false);
    expect(applyCanvasEdit({ baseYaml: v1, nextYaml: v2, by: 'p', why: 'w' }, { root, policy }).ok).toBe(true);
    const v3 = yamlOf({ id: 'chk', purpose: 'p', nodes: ['a', 'b', 'c'], failTo: {} });
    const stale = applyCanvasEdit({ baseYaml: v1, nextYaml: v3, by: 'other', why: 'w' }, { root, policy });
    expect(!stale.ok && stale.error).toBe('stale_base');
  });
});

// ─── 대표 «시뮬 많이» — random edit sequences ──────────────────────────────────────────────────────────────────────────

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

function randomEdit(m: Model, rand: () => number, fresh: () => string): Model {
  const pick = Math.floor(rand() * 3);
  if (pick === 0 || m.nodes.length < 2) {
    const at = 1 + Math.floor(rand() * m.nodes.length);
    return { ...m, nodes: [...m.nodes.slice(0, at), fresh(), ...m.nodes.slice(at)] };
  }
  if (pick === 1) {
    const at = 1 + Math.floor(rand() * (m.nodes.length - 1));
    const gone = m.nodes[at];
    const failTo = { ...m.failTo };
    delete failTo[gone];
    return { ...m, nodes: m.nodes.filter((_, i) => i !== at), failTo };
  }
  const node = m.nodes[Math.floor(rand() * m.nodes.length)];
  return { ...m, failTo: { ...m.failTo, [node]: (m.failTo[node] ?? 'failed') === 'failed' ? 'done' : 'failed' } };
}

export const SIM_SEEDS = 20;

describe('CANVAS-EDIT-DIFF — simulation: random edit sequences, rollback to any row', () => {
  test(`${SIM_SEEDS} seeds × (apply k → roll back to a random row → hash matches)`, () => {
    let sims = 0;
    let passed = 0;
    let applies = 0;
    let rollbacks = 0;
    for (let seed = 1; seed <= SIM_SEEDS; seed++) {
      const root = freshRoot();
      const rand = rng(seed);
      let n = 0;
      const fresh = () => `n${seed}_${n++}`;
      let model: Model = { id: `sim-${seed}`, purpose: `seed ${seed}`, nodes: ['start'], failTo: {} };
      const k = 3 + Math.floor(rand() * 6);
      const hashes: string[] = [];
      const h0 = graphV2VersionHash(yamlOf(model), model.id);
      if (!h0.ok) throw new Error('h0');
      hashes.push(h0.hash);
      let ok = true;
      for (let i = 0; i < k; i++) {
        const next = randomEdit(model, rand, fresh);
        const r = applyCanvasEdit({ baseYaml: yamlOf(model), nextYaml: yamlOf(next), by: `sim:${seed}`, why: `edit ${i}` }, { root, policy, now: tick });
        if (!r.ok) { ok = false; break; }
        if (r.changed) {
          applies++;
          if (JSON.stringify(applyV2Diff(docOf(model), r.row.diff)) !== JSON.stringify(docOf(next))) ok = false;
        }
        hashes.push(r.hash);
        model = next;
      }
      const history = readCanvasApplyHistory(model.id, { root, policy }).filter((row) => row.action === 'apply');
      // roll back to a random history row (undo it) and to a random earlier hash; both must land exactly on that hash
      if (ok && history.length > 0) {
        const row = history[Math.floor(rand() * history.length)];
        const rb = rollbackCanvas(model.id, { row: row.seq }, { by: `sim:${seed}`, why: 'undo row' }, { root, policy, now: tick });
        rollbacks++;
        if (!rb.ok || rb.hash !== row.fromHash || getActiveGraphVersion(model.id, root, policy)?.activeVersion !== row.fromHash) ok = false;
        const target = hashes[Math.floor(rand() * hashes.length)];
        const rb2 = rollbackCanvas(model.id, target, { by: `sim:${seed}`, why: 'to hash' }, { root, policy, now: tick });
        rollbacks++;
        const pinned = pinActiveGraph(model.id, { root, policy });
        const re = pinned ? graphV2VersionHash(pinned.yaml, model.id) : null;
        if (!rb2.ok || !re?.ok || re.hash !== target) ok = false;
      }
      sims++;
      if (ok) passed++;
    }
    console.log(`SIM canvas-apply-history seeds=${sims} passed=${passed} applies=${applies} rollbacks=${rollbacks}`);
    expect(passed).toBe(sims);
    expect(sims).toBe(SIM_SEEDS);
  });
});

test('canvas apply emits one success on retransmission and one structured refusal', () => {
  const root = freshRoot();
  const baseYaml = yamlOf({ id: 'observe-apply', purpose: 'before', nodes: ['a'], failTo: {} });
  const nextYaml = yamlOf({ id: 'observe-apply', purpose: 'after', nodes: ['a', 'b'], failTo: {} });
  const edit = { baseYaml, nextYaml, by: 'synthetic', why: 'test' };
  const rows: DebugEvent[] = [];
  const off = debug.registerSink({ name: 'canvas-apply-test', emit: row => rows.push(row) });
  try {
    expect(applyCanvasEdit(edit, { root, policy }).ok).toBe(true);
    applyCanvasEdit(edit, { root, policy });
    expect(applyCanvasEdit({ ...edit, nextYaml: '[invalid' }, { root, policy }).ok).toBe(false);
    expect(rows.filter(row => row.category === 'canvas.apply').map(row => [row.event, row.data])).toEqual([
      ['applied', expect.objectContaining({ graph: 'observe-apply', from_hash: expect.any(String), to_hash: expect.any(String), by: 'synthetic' })],
      ['failed', expect.objectContaining({ reason: 'graph_id_mismatch' })],
    ]);
  } finally { off(); }
});

test('Weave ignores no-op saves and suggests each repeated refusal only once per window', () => {
  const noop = { firstChatDraft: true, manuallyEdited: false,
    result: { ok: true, changed: false, reason: 'same-version', hash: 'same' } } as const;
  const refused = (check: string) => ({
    firstChatDraft: true, manuallyEdited: false,
    result: { ok: false, error: 'checks_failed', issues: [{ check, path: 'entry', message: 'invalid' }] },
  } as const);
  expect(weaveApplyKpis([noop])).toEqual({ firstDraftApplyRate: null, uneditedApplyRate: null, suggestions: [] });
  const history = [noop, refused('schema'), refused('lint'), refused('schema'), refused('lint')];
  expect(weaveApplyKpis(history)).toEqual({ firstDraftApplyRate: 0, uneditedApplyRate: null, suggestions: [] });
  expect(weaveApplyKpis([...history, refused('schema'), refused('schema')]).suggestions).toEqual([
    { reason: 'checks_failed: schema', field: 'Authoring constraints for checks_failed: schema' },
  ]);
});
