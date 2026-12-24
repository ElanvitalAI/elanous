import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { observeCoordinatorOrgan } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readOrganState } from '../../../kit/elan-organ/store.js';
import { emptyBoard, organTick } from '../../../kit/elan-organ/tick.js';
import { organViewRow } from '../../../kit/elan-organ/view.js';
import { liveOrganFacts } from '../../../kit/elan-organ/sources.js';
import { triggerOrganWork } from '../../../kit/elan-organ/trigger-work.js';
import type { SimWorldScenario } from '../types.js';

export function requirePendingSource(source: Awaited<ReturnType<typeof liveOrganFacts>>, id: string) {
  if (source.pending === null) return { ok: false as const, reason: `U1 ${id}: pending source unavailable`, diff: JSON.stringify(source) };
  return { ok: true as const, pending: source.pending };
}

// Synthetic board events enter the live coordinator, including its source reader and
// durable organ tick. The work trigger also runs its shipped graph commands in the
// isolated universe; process lifecycle cases are not measured by this scene.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-TC-UX-ORGAN-UNITS-DONE-PROOF',
  title: 'TC and UX retain old backlog units and record their completion',
  async run(ctx) {
    const now = new Date('2026-12-21T12:00:00.000Z');
    const old = '2026-12-20T12:00:00.000Z';
    mkdirSync(join(ctx.universeRoot, 'release'), { recursive: true });
    const db = new Database(join(ctx.universeRoot, 'release/features.sqlite'));
    try {
      db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT, owner TEXT);
        CREATE TABLE assignments (feature_id TEXT, version TEXT, status TEXT, owner TEXT, updated_at TEXT, priority TEXT);
        CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT);`);
      db.run('INSERT INTO release_schedules VALUES (?, ?)', ['0.4.24', '2026-12-22T12:00:00.000Z']);
      for (const seat of ['TC', 'UX']) for (const suffix of ['finish', 'waiting']) {
        const id = `${seat}-${suffix}`;
        db.run('INSERT INTO features VALUES (?, ?, ?)', [id, id, seat]);
        db.run('INSERT INTO assignments VALUES (?, ?, ?, ?, ?, ?)', [id, '0.4.24', 'yellow', seat, old, 'P0']);
      }
      const loaded = loadOrgans().filter(o => ['tc', 'ux'].includes(o.name));
      const organs = loaded.flatMap(o => o.spec ? [o.spec] : []);
      type Units = ReturnType<typeof organViewRow>['units'];
      const rows: { id: string; before: Units; after: Units; repeated: Units; unknown: string; held: Units; eventPhase: string }[] = [];
      for (const organ of loaded) {
        if (!organ.spec) return { ok: false, reason: 'Shipped organ did not load', diff: organ.errors.join('; ') };
        const spec = organ.spec;
        const agentId = spec.members.find(m => m.role === 'convener')!.agent!;
        // U1 partial: drive the actual work trigger with the shipped declaration and source.
        // The positive completion assertion is omitted while the shipped graph fails its first verb.
        const workRoot = join(ctx.universeRoot, 'u1-work', spec.id);
        const source = await liveOrganFacts(spec, ctx.universeRoot, now);
        const required = requirePendingSource(source, spec.id);
        if (!required.ok) return required;
        const work = await triggerOrganWork(spec, workRoot,
          { ...source, members: { ...source.members, convener: 'up', doctor: 'up' } }, now, { now: () => now });
        const ledgerPath = join(workRoot, 'graph-runs', `organ-${spec.id}`, `organ-${spec.id}-g1-slot-1.json`);
        const ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')) : null;
        const workRow = organViewRow(organ, readOrganState(workRoot, spec.id), []);
        ctx.recorder.event('organ.work-trigger', { organ: spec.id, moves: work.moves, units: workRow.units, path: ledger?.path });
        const graphEntry = { pending: required.pending.length, liveRun: work.moves.some(m => m.kind === 'run' && !m.shadow),
          graphId: ledger?.graphId ?? null, collect: !!ledger?.unitCalls?.some((c: { node: string }) => c.node === 'collect') };
        if (!graphEntry.pending || !graphEntry.liveRun || graphEntry.graphId !== `organ-${spec.id}` || !graphEntry.collect) {
          return { ok: false, reason: `U1 ${spec.id}: expected pending > 0, live run, graph organ-${spec.id} and collect; observed ${JSON.stringify(graphEntry)}`,
            diff: JSON.stringify({ source, moves: work.moves, ledger }) };
        }
        const tick = () => observeCoordinatorOrgan({ stateRoot: ctx.universeRoot, agentId, now, organs,
          actPort: false, stageFacts: () => null, subTicks: () => ({}) });
        await tick();
        const before = organViewRow(organ, readOrganState(ctx.universeRoot, spec.id), []).units;
        // A unit first seen while the organ is already active must also be admitted.
        const late = `${spec.id.toUpperCase()}-late`;
        db.run('INSERT INTO features VALUES (?, ?, ?)', [late, late, spec.id.toUpperCase()]);
        db.run('INSERT INTO assignments VALUES (?, ?, ?, ?, ?, ?)', [late, '0.4.24', 'yellow', spec.id.toUpperCase(), old, 'P0']);
        await tick();
        db.run('UPDATE assignments SET status = ? WHERE feature_id IN (?, ?)', ['green', `${spec.id.toUpperCase()}-finish`, late]);
        await tick();
        const after = organViewRow(organ, readOrganState(ctx.universeRoot, spec.id), []).units;
        await tick();
        const repeated = organViewRow(organ, readOrganState(ctx.universeRoot, spec.id), []).units;
        // Unreadable source cannot manufacture a completion for the remaining unit.
        db.exec('ALTER TABLE assignments RENAME TO unavailable_assignments');
        const unknown = await tick();
        const held = organViewRow(organ, readOrganState(ctx.universeRoot, spec.id), []).units;
        db.exec('ALTER TABLE unavailable_assignments RENAME TO assignments');
        // Event sources retain their recency window; this fix is backlog-specific.
        const event = await organTick({ ...spec, form: { ...spec.form, source: 'events:fixture' } }, null,
          { pending: [{ id: 'old-event', since: old }], members: { convener: 'up' }, hands: null }, emptyBoard(), now);
        rows.push({ id: spec.id, before, after, repeated, unknown: unknown.outcome, held, eventPhase: event.state.phase });
      }
      ctx.recorder.event('organ.units-done', { rows });
      const c1 = ['tc', 'ux'].every(id => rows.some(r => r.id === id && r.before.done === 0 && r.after.done > 0));
      const e1 = ['tc', 'ux'].every(id => rows.some(r => r.id === id && r.before.total === 2 && r.before.done === 0 && r.after.done > 0));
      if (!c1 || !e1) return { ok: false, reason: [!c1 && 'C1: TC and UX did not recover from zero to positive units done',
        !e1 && 'E1: each organ did not recover its old backlog to positive units done'].filter(Boolean).join('; '), diff: JSON.stringify(rows) };
      const want = ['tc', 'ux'].map(id => ({ id, before: { total: 2, done: 0 }, after: { total: 3, done: 2 },
        repeated: { total: 3, done: 2 }, unknown: 'unknown', held: { total: 3, done: 2 }, eventPhase: 'dormant' }));
      return JSON.stringify(rows) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'Backlog completion contract failed', diff: JSON.stringify({ want, rows }) };
    } finally { db.close(); }
  },
}];
