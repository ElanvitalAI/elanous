/**
 * WEAVE-FREEZE-APPEND proof (0.4.13 P1 · ops-synthetic · WEAVE-DYNAMIC-ELAN §2b·§2c).
 * C1 — appended nodes (run-local version) show as a run-end diff strip with once · freeze · discard; freeze sends a
 *      proposal through the CANVAS-EDIT-DIFF apply checks and only a person presses apply; a replayed event appends
 *      once; an out-of-scope diff is refused.
 * E1 — the same append event delivered twice → one appended node.
 * U1 — synthetic run where a supervisor appends one node → strip → freeze → new version hash after a human apply.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { applyButton, freezeStripView } from './weave-freeze';
import { appendEventsFromRunSteps, applyFreeze, chooseDiscard, chooseFreeze, chooseOnce, freezeStrip, proposeFreeze, runLocalWeave } from '../../../../../src/graph-v2/author/weave-freeze';
import { freezeWeave, insertEvents } from '../../../../../src/graph-v2/author/weave-freeze.fixture';
import { graphV2VersionHash, readCanvasApplyHistory } from '../../../../../src/graph-v2/author/apply-history';

const hashOf = (yaml: string) => { const r = graphV2VersionHash(yaml, 'digest'); if (!r.ok) throw new Error(JSON.stringify(r.issues)); return r.hash; };

describe('U1 ⊕ C1 — supervisor appends one node → strip → freeze → person applies → new version', () => {
  test('strip «이 런에서 생긴 변경 3» · once is default · proposal passes · supervisor cannot apply · person can', () => {
    const root = mkdtempSync(join(tmpdir(), 'freeze-u1-'));
    try {
      const local = runLocalWeave(freezeWeave, 'run-1', insertEvents('run-1', 'review', 'summarize', 'publish'));
      expect(local.refused).toEqual([]);
      expect((parse(local.runLocalYaml) as { nodes: { id: string }[] }).nodes.map((n) => n.id)).toEqual(['fetch', 'summarize', 'publish', 'review']);
      expect(local.runLocalYaml.startsWith('# daily digest weave (canon)')).toBe(true);
      const strip = freezeStrip(local, { root })!;
      const view = freezeStripView(strip);
      expect(view.title).toBe('이 런에서 생긴 변경 3');
      expect(view.rows.map((r) => r.text)).toEqual(['+ review (gate)', 'summarize publish → review', 'review ∅ → publish']);
      expect(view.buttons).toEqual([{ choice: 'once', label: '이번만', primary: true }, { choice: 'freeze', label: '굳히기', primary: false }, { choice: 'discard', label: '버리기', primary: false }]);
      expect(chooseOnce(local)).toEqual({ choice: 'once' });
      expect(readCanvasApplyHistory('digest', { root })).toEqual([]);

      const proposal = chooseFreeze(local);
      expect(proposal.issues).toEqual([]);
      expect(applyButton(proposal, { kind: 'supervisor' })).toEqual({ visible: false, enabled: false, reason: '적용은 사람만' });
      expect(applyButton(proposal, { kind: 'person' })).toEqual({ visible: true, enabled: true });
      expect(applyFreeze(local, proposal, { kind: 'supervisor', id: 'digest-keeper' }, 'keep review', { root })).toMatchObject({ ok: false, error: 'person_only' });
      expect(readCanvasApplyHistory('digest', { root })).toEqual([]);

      const applied = applyFreeze(local, proposal, { kind: 'person', id: 'owner' }, 'keep review', { root });
      expect(applied.ok).toBe(true);
      if (!applied.ok) return;
      expect(applied.apply.hash).toBe(hashOf(local.runLocalYaml));
      expect(applied.apply.hash).not.toBe(hashOf(freezeWeave));
      const rows = readCanvasApplyHistory('digest', { root });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.why).toBe('keep review · promoted_from: [run-1]');
      expect(rows[0]!.by).toBe('person:owner');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('E1 — the same append event twice → one node', () => {
  test('a replayed eventId is already-appended; a conflicting replay is refused', () => {
    const events = insertEvents('run-2', 'review', 'summarize', 'publish');
    const local = runLocalWeave(freezeWeave, 'run-2', [...events, events[0]!, events[1]!]);
    expect(local.changes).toHaveLength(3);
    expect(local.alreadyAppended).toEqual(['review-add', 'review-in']);
    expect((parse(local.runLocalYaml) as { nodes: { id: string }[] }).nodes.filter((n) => n.id === 'review')).toHaveLength(1);
    const conflict = { ...events[0]!, step: { ...events[0]!.step, node: 'other' } } as typeof events[0];
    expect(runLocalWeave(freezeWeave, 'run-2', [events[0]!, conflict]).refused[0]!.reason).toMatch(/identity conflict/u);
  });
});

describe('out-of-scope · discard', () => {
  test('a freeze carrying a canon edit or a foreign node is refused and the person cannot apply it', () => {
    const local = runLocalWeave(freezeWeave, 'run-3', insertEvents('run-3', 'review', 'summarize', 'publish'));
    for (const tampered of [
      local.runLocalYaml.replace('{ id: fetch, type: gate }', '{ id: fetch, type: gate, max_visits: 4 }').replace('id: fetch\n    type: gate', 'id: fetch\n    type: gate\n    max_visits: 4'),
      local.runLocalYaml.replace('purpose: digest', 'purpose: something else'),
      // An event-named slot routed to a target the event did not name · an appended node with settings it was not added with.
      local.runLocalYaml.replace(/from: review\n(\s+)to: publish/u, 'from: review\n$1to: fetch'),
      local.runLocalYaml.replace(/id: review\n(\s+)type: gate/u, 'id: review\n$1type: gate\n$1max_visits: 9'),
    ]) {
      expect(tampered).not.toBe(local.runLocalYaml);
      const proposal = proposeFreeze(local, tampered);
      expect(proposal.applicable).toBe(false);
      expect(proposal.issues.some((i) => i.check === 'freeze-scope')).toBe(true);
      expect(applyButton(proposal, { kind: 'person' }).enabled).toBe(false);
      // Even a caller who builds the proposal by hand (applicable: true) cannot apply a text the events did not fold.
      const forged = { ...proposal, applicable: true, issues: [] };
      expect(applyFreeze(local, forged, { kind: 'person', id: 'owner' }, 'x', { root: mkdtempSync(join(tmpdir(), 'freeze-oos-')) })).toMatchObject({ ok: false, error: 'not_applicable' });
    }
  });

  test('a run whose fold refused an event (identity conflict) is partial — never proposed as applicable', () => {
    const events = insertEvents('run-9', 'review', 'summarize', 'publish');
    const conflict = { ...events[0]!, step: { ...events[0]!.step, node: 'other' } } as typeof events[0];
    const local = runLocalWeave(freezeWeave, 'run-9', [...events, conflict]);
    const proposal = chooseFreeze(local);
    expect(proposal.applicable).toBe(false);
    expect(proposal.issues[0]).toMatchObject({ check: 'freeze-events', path: 'review-add' });
    expect(applyFreeze(local, proposal, { kind: 'person', id: 'owner' }, 'x', { root: mkdtempSync(join(tmpdir(), 'freeze-partial-')) })).toMatchObject({ ok: false, error: 'not_applicable' });
  });

  test('discard leaves the canon alone and flags the same change on the next run', () => {
    const root = mkdtempSync(join(tmpdir(), 'freeze-discard-'));
    try {
      const first = runLocalWeave(freezeWeave, 'run-4', insertEvents('run-4', 'review', 'summarize', 'publish'));
      expect(chooseDiscard(first, 'owner', { root })).toEqual({ choice: 'discard', tombstones: 3 });
      expect(readCanvasApplyHistory('digest', { root })).toEqual([]);
      const next = runLocalWeave(freezeWeave, 'run-5', insertEvents('run-5', 'review', 'summarize', 'publish', 'again'));
      expect(freezeStripView(freezeStrip(next, { root })!).rows.every((r) => r.discardedBefore)).toBe(true);
      const different = runLocalWeave(freezeWeave, 'run-6', insertEvents('run-6', 'audit', 'fetch', 'summarize'));
      expect(freezeStripView(freezeStrip(different, { root })!).rows.some((r) => r.discardedBefore)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('run ledger steps (RunStep) become append events — trigger id as the key, views skipped, a replayed trigger appends once', () => {
    const steps = [
      { seq: 1, ts: 't', type: 'node-added' as const, node: 'review', kind: 'gate', decider: 'loop:digest-keeper@1', reason: 'needed', trigger: 'evt-9' },
      { seq: 2, ts: 't', type: 'edge-rerouted' as const, from: 'summarize', outcome: '', to: 'review', was: 'publish', decider: 'loop:digest-keeper@1', reason: 'route' },
      { seq: 3, ts: 't', type: 'edge-rerouted' as const, from: 'review', outcome: '', to: 'publish', was: '', decider: 'loop:digest-keeper@1', reason: 'continue' },
      { seq: 4, ts: 't', type: 'priority-changed' as const, node: 'review', from: 1, to: 2, decider: 'x', reason: 'view only' },
      { seq: 5, ts: 't', type: 'node-added' as const, node: 'review', kind: 'gate', decider: 'loop:digest-keeper@1', reason: 'needed', trigger: { eventId: 'evt-9' } },
    ];
    const events = appendEventsFromRunSteps('digest', 'run-8', steps);
    expect(events.map((e) => e.eventId)).toEqual(['evt-9', 'seq-2', 'seq-3', 'evt-9']);
    const local = runLocalWeave(freezeWeave, 'run-8', events);
    expect(local.changes).toHaveLength(3);
    expect(local.alreadyAppended).toEqual(['evt-9']);
    expect(chooseFreeze(local).applicable).toBe(true);
  });

  test('a run with no appends shows no strip', () => {
    expect(freezeStrip(runLocalWeave(freezeWeave, 'run-7', []))).toBeNull();
  });
});
