// CONDUCTOR-LENDS-A-CHUNK — the ports of lend-chunk.ts at HQ. The first work is the measuring of cells: independent pieces, no product file is changed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { carryChunk } from '../grid/carry-live.js';
import { envelopeId } from '../grid/envelope.js';
import { boardRows } from '../grid/green-rows.js';
import { listCells, makePartListChunk } from '../grid/part-lists.js';
import { BRANCHES, type Branch } from '../grid/green-command-types.js';
import type { GreenPlan } from '../grid/green-command.js';
import { policiesDir, resolveOpsValues, withOpsValues } from '../ops-values/reader.js';
import { rowLive } from '../ops-values/index.js';
import { hostPathAbsolute } from '../../worker/host-layout.js';
import type { ConductorDeps } from './graph-nodes.js';
import { bookPath, type ChunkShipment, type ChunkShipmentResult, type LendPorts } from './lend-chunk.js';
import { nextGoal } from './lend-goals.js';
import { liveShipToHq, loadFleetConductorPolicy, readLedger } from './graph-nodes.js';
import type { ChunkRow } from './lend-policy.js';

const lines = (path: string): string[] => readFileSync(path, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
export function greenLendFresh(fresh: () => ConductorDeps, plan: NonNullable<LendPorts['plan']>, initial?: { readonly captainShare: number; readonly allShare: number }): () => ConductorDeps {
  let last = initial;
  return () => {
    const base = fresh(), current = plan();
    if (current && typeof current !== 'string' && current.shares) last = current.shares;
    const shares = !current || typeof current === 'string' ? undefined : last;
    return shares ? { ...base, policy: { ...base.policy, grid: { ...base.policy.grid, ...shares } } } : base;
  };
}
/** One line for each cell the grid has or had; an ended one names its commit. */
export const takenText = (rows: readonly ChunkRow[]): string => rows.flatMap(r => Object.keys(r.goals).flatMap(g => !r.end ? [g] : g in (r.ended ?? {}) ? [`${g}\t끝남\t${r.ended![g] ?? '커밋 없음'}`] : [])).map(l => `${l}\n`).join('');

export function liveLend(fresh: () => ConductorDeps, ports?: { evidenceOf?: (cell: string) => string | undefined; /** the contract rows of a cell as they stand on the board */ rowsOf?: (cell: string) => [string, string][] | undefined; shipPolicy?: typeof loadFleetConductorPolicy; shipGh?: Parameters<typeof liveShipToHq>[3]; landChunk?: (stateRoot: string, repo: string, pr: number) => Promise<{ green: boolean; code: string; why: string }> }): LendPorts {
  const d = fresh(), lend = d.policy.grid.lend, root = dirname(dirname(d.dir));
  /* eslint-disable-next-line @typescript-eslint/no-require-imports */
  const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
  const at = (path: string): string => path.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()), repo = at(d.policy.ship.cwd);
  const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: d.policy.ship.timeoutSec * 1000 });
  const plan = (): NonNullable<LendPorts['plan']> extends () => infer R ? R : never => {
    try {
      const values = resolveOpsValues(root), now = fresh().ports.clock?.() ?? Date.now(); if (values.unreadable) return 'operating values are unreadable';
      const old = values.rows.find(r => r.key === 'green-command.yaml#step_max' && rowLive(r, now));
      if (old && !values.rows.some(r => r.key === 'green-command.yaml#width' && rowLive(r, now))) return 'the old step limit needs a width';
      const policyFile = join(policiesDir(), 'green-command.yaml');
      const policy = withOpsValues('green-command.yaml', parse(readFileSync(policyFile, 'utf8')), { stateRoot: root, now, readonly: true, requiredKey: 'green-command.yaml#width' }) as { width: number; plan_min: number; steps: Record<string, { chunks: number; captain_share: number; all_share: number }> };
      if (!Number.isInteger(policy.width) || policy.width < 0 || policy.width > Math.max(...Object.values(policy.steps).map(s => s.chunks)) || !Number.isFinite(policy.plan_min) || policy.plan_min <= 0) return 'green command values are invalid';
      // No plan was ever written: the hand list goes on as before. Width 0 stops that way too.
      const file = join(root, 'loop-agents/grid/green-command-plan.json'); if (!existsSync(file)) return policy.width === 0 ? 'width 0 stops new chunks' : null;
      const value = JSON.parse(readFileSync(file, 'utf8')) as GreenPlan;
      if (!Number.isFinite(value.at) || value.at > now || now - value.at > policy.plan_min * 60_000 || typeof value.main !== 'string' || !Array.isArray(value.chunks)) return 'the green command plan is old or unreadable';
      if (!Number.isInteger(value.step) || value.step < 0 || value.chunks.some(c => !c || !BRANCHES.includes(c.branch) || typeof c.organ !== 'string' || !Array.isArray(c.cells) || !c.cells.length || c.cells.some((x: unknown) => typeof x !== 'string' || !x))) return 'the green command plan is invalid';
      if (policy.width === 0 || value.step === 0) return { plan: { ...value, step: 0, chunks: [] }, atOnce: 0 };
      const step = policy.steps[String(value.step)];
      if (!step || !Number.isInteger(step.chunks) || step.chunks < 1 || step.chunks > policy.width || ![step.captain_share, step.all_share].every(x => Number.isFinite(x) && x >= 0 && x <= 1)) return 'the plan step exceeds the width or has invalid shares';
      return { plan: value, atOnce: step.chunks, shares: { captainShare: step.captain_share, allShare: step.all_share } };
    } catch (error) { return `green command plan unavailable: ${String(error instanceof Error ? error.message : error).slice(0, 160)}`; }
  };
  // Every server has the commit of the installed build, so no piece waits for main there.
  const startCommit = () => { const build = /\/versions\/[^/]*-([0-9a-f]{12})\//u.exec(import.meta.dir)?.[1]; return git('rev-parse', build ? `${build}^{commit}` : 'refs/remotes/origin/main'); };
  return {
    plan,
    load: () => loadavg()[1]!,
    goals: async (taken, o) => {
      const lane = fresh().policy.grid.lend.goals; if (!lane) return 'no values for goals';
      const next = nextGoal(readLedger(fresh()), lane, taken); if (typeof next === 'string') return next;
      const base = startCommit(); if (base.status !== 0) return `the start commit could not be read: ${base.stderr.trim().slice(0, 160)}`;
      return { chunk: { batch: o.batch, captain: o.captain, base: base.stdout.trim(), places: 1, want: 0, tries: 2, envelopes: [next.piece] }, goals: { [envelopeId(next.piece)]: [next.goal] } };
    },
    wait: ms => new Promise(ok => { setTimeout(ok, ms); }),   // the wait: one round a minute, so a captain and its seats are not asked more often
    carry: (ask, say, wait) => carryChunk(root, ask, say, wait, greenLendFresh(fresh, plan, ask.shares)),
    keepFor: (goal, head) => git('push', '-q', hostPathAbsolute(d.checkpoint!.hq.store), `+${head}:${d.checkpoint!.hq.fetchRefPrefix}grid/${goal}`).status === 0,
    shipChunk: async (shipment: ChunkShipment): Promise<ChunkShipmentResult> => {
      const policy = (ports?.shipPolicy ?? loadFleetConductorPolicy)(), body = `칸: GRID-LANDS-WHAT-IT-MADE\n\nChunk ${shipment.batch} gathered branch ${shipment.branch} at ${shipment.head}.\nGoals: ${shipment.goals.join(', ')}.\n\nThis is the retained gathered branch; piece heads are not shipped separately. The system's goal-to-main path checks, reviews, and lands it.`,
        result = liveShipToHq({ host: shipment.host, branch: shipment.branch, from: shipment.branch, expectedHead: shipment.head, missionCheck: true, goalId: shipment.batch, title: `fix(grid): land gathered chunk ${shipment.batch}`, body, draft: false }, policy, repo, ports?.shipGh);
      if (!result.ok || !result.pr) return { outcome: 'retry', detail: result.ok ? 'the guarded path returned no pull request' : result.detail };
      const stateRoot = dirname(dirname(d.dir));
      try {
        const walked = ports?.landChunk ? await ports.landChunk(stateRoot, repo, result.pr) : await (await import('../../land-graph/goal-flow/live.js')).runGoal(stateRoot, repo, { pr: result.pr, startedBy: 'fleet-conductor-chunk' }, true);
        if (!walked.green) return { outcome: 'retry', pr: result.pr, head: result.head, detail: `${walked.code}: ${walked.why}` };
        return { outcome: 'landed', pr: result.pr, head: result.head, detail: walked.why };
      } catch (error) { return { outcome: 'retry', pr: result.pr, head: result.head, detail: `goal-to-main unavailable: ${String(error).slice(0, 300)}` }; }
    },
    notifyCaptain: (shipment, result) => {
      const detail = result.outcome === 'landed' ? `chunk ${shipment.batch} landed as PR #${result.pr}` : `chunk ${shipment.batch} needs repair on ${shipment.branch}: ${result.detail}`;
      d.ports.mail(`chunk-result:${shipment.batch}:${result.outcome}:${result.pr ?? 'none'}`, d.policy.cards.from, shipment.captain, detail);
    },
    saveBook: (batch, book) => { writeFileSync(`${at(bookPath(d, batch))}.tmp`, JSON.stringify(book)); renameSync(`${at(bookPath(d, batch))}.tmp`, at(bookPath(d, batch))); },
    tell: rows => { const path = at(lend.taken); writeFileSync(`${path}.tmp`, takenText(rows)); renameSync(`${path}.tmp`, path); },
    work: async (taken, o) => {
      const cells = at(lend.cells), busy = at(lend.busy); if (!o.plan && !existsSync(cells)) return `nobody gave the grid cells yet (${cells})`;
      if (!existsSync(busy)) return `which cells are measured elsewhere is not known (${busy})`;   // not known is not none
      const { makeGreenChunk } = await import('../grid/green-chunk.js'), { boardEvidence } = await import('../../release-loop/board-evidence.js'), { opsNumber } = await import('../ops-values/reader.js'), { undoStoreRoot } = await import('../undo-records/store.js');
      if (!o.plan) {
        const elsewhere = new Set(lines(busy)), names = lines(cells).filter(c => !taken.has(c) && !elsewhere.has(c)), atOnce = o.pieces * opsNumber('grid-green-measure.yaml#piece_cells'); if (!names.length) return 'every cell on the list is measured or has a body';
        const base = startCommit(); if (base.status !== 0) return `the start commit could not be read: ${base.stderr.trim().slice(0, 160)}`;
        const locked = lines(at(lend.locked)).map(l => JSON.parse(l) as Parameters<typeof makeGreenChunk>[0]['locked'][number]);
        const evidenceOf = ports?.evidenceOf ?? await boardEvidence(undefined), no: string[] = [];
        // Cells that cannot be measured, or are already, stay on the list. They must not stand in front of the others for ever.
        for (let i = 0; i < names.length; i += atOnce) {
          const made = makeGreenChunk({ repo, stateRoot: undoStoreRoot(), base: base.stdout.trim(), batch: o.batch, captain: o.captain, places: o.places, names: names.slice(i, i + atOnce), busy: [...elsewhere, ...taken], locked, evidenceOf });
          const envelopes = made.chunk.envelopes.slice(0, o.pieces); no.push(...made.omitted.map(x => `${x.cell} ${x.reason}`));
          if (envelopes.length) return { chunk: { ...made.chunk, envelopes }, goals: Object.fromEntries(envelopes.map(e => [envelopeId(e), e.measurement!.locked.map(c => c.cell)])) };
        }
        return `none of ${names.length} cells can be measured: ${no.slice(0, 3).join(', ')}`;
      }
      const rowsOf = ports?.rowsOf ?? await boardRows();
      const lists: typeof makeGreenChunk = input => {
        const asked = input.names.flatMap(cell => { const rows = rowsOf(cell); return rows?.length ? [{ cell, rows }] : []; }); if (!asked.length) throw new Error('no planned cell has a contract now');
        return { chunk: makePartListChunk({ ...input, cells: asked, size: opsNumber('grid-green-measure.yaml#list_cells') }), omitted: input.names.filter(n => !asked.some(a => a.cell === n)).map(cell => ({ cell, reason: 'it has no contract now' })) };
      };
      const builders: Partial<Record<Branch, typeof makeGreenChunk>> = { 'find-lines': makeGreenChunk, 'write-list': lists }, make = builders[o.plan.branch]; if (!make) return `the ${o.plan.branch} branch has no chunk maker`;
      const elsewhere = new Set(lines(busy)), names = o.plan.cells.filter(c => !taken.has(c) && !elsewhere.has(c)); if (!names.length) return 'every planned cell is measured or has a body';
      const current = plan(); if (!current || typeof current === 'string' || !/^[0-9a-f]{40}$/u.test(current.plan.main)) return 'the planned main commit is unknown';
      const base = git('rev-parse', `${current.plan.main}^{commit}`); if (base.status !== 0) return `the start commit could not be read: ${base.stderr.trim().slice(0, 160)}`;
      const locked = lines(at(lend.locked)).map(l => JSON.parse(l) as Parameters<typeof makeGreenChunk>[0]['locked'][number]);
      const evidenceOf = ports?.evidenceOf ?? await boardEvidence(undefined), made = make({ repo, stateRoot: undoStoreRoot(), base: base.stdout.trim(), batch: o.batch, captain: o.captain, places: o.places, names, busy: [...elsewhere, ...taken], locked, evidenceOf, now: Object.fromEntries(names.flatMap(n => { const rows = rowsOf(n); return rows ? [[n, rows]] : []; })) });
      const envelopes = made.chunk.envelopes;
      if (envelopes.length) return { chunk: { ...made.chunk, envelopes }, goals: Object.fromEntries(envelopes.map(e => [envelopeId(e), e.measurement?.locked.map(c => c.cell) ?? listCells(e.do)])) };
      return `none of ${names.length} cells can be measured: ${made.omitted.slice(0, 3).map(x => `${x.cell} ${x.reason}`).join(', ')}`;
    },
  };
}
