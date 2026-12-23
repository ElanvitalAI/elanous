// SIM-WORLD supervisors · RELEASE-ROSTER-NEXT-AUTO (0.4.14 P1): the next board's roster applies itself right after publish.
// C1 the roster ledger keeps one row per version (writing 0.4.11 leaves 0.4.10) · C2/U1 a synthetic publish-complete at the
// release graph's real `publish` node → the board-flip step activates the next board's pre-written rank → work next follows
// it · E1 no pre-written rank = priority order, no error · E2 a rank id off the next board is reported, the rest applies.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPullPolicy, parsePullPolicy, pullPolicyPath, readRoster, rosterRank, writeRoster } from '../../../kit/work-pull/index.js';
import { createRun, loadRun, markDone, readLedger, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const CURRENT = '0.4.10', NEXT = '0.4.11';
const NOW = new Date('2026-12-10T06:00:00Z');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });

/** The next board: NEXT-A outranks NEXT-B by priority, so a rank that puts NEXT-B first is visible in the pull order. */
const board = (): BoardCell[] => [
  { id: 'NEXT-A', title: 'NEXT-A', status: 'yellow', priority: 'P0', doneCriterion: 'NEXT-A done', updatedAt: NOW.toISOString() },
  { id: 'NEXT-B', title: 'NEXT-B', status: 'yellow', priority: 'P1', doneCriterion: 'NEXT-B done', updatedAt: NOW.toISOString() },
];

/** Two hands pull from the next board with the rank work next reads live (the active ledger row for that version). */
function pullOrder(root: string): string[] {
  const cells = board();
  const deps = {
    now: () => NOW.getTime(), version: NEXT, cells: () => cells, scopeOf: () => 'TC', lastActiveMs: () => undefined,
    policy: () => loadPullPolicy(), rosterRank: () => rosterRank(readRoster(root), NEXT),
    swap: (id: string, input: { to: string }) => {
      const i = cells.findIndex((c) => c.id === id);
      if (i < 0) return { outcome: 'missing' as const };
      cells[i] = { ...cells[i]!, owner: input.to };
      return { outcome: 'swapped' as const };
    },
  };
  return ['TC-1', 'TC-2'].map((seat) => { const r = workNext(seat, deps); return r.code === 0 ? r.cell.id : `code ${r.code}`; });
}

/** U1: the real release DAG for CURRENT · publish marked done (synthetic publish-complete) · one tick runs board-flip. */
async function publish(root: string) {
  const plan = { instanceRoot: root, repo: root, seatState: root };
  createRun(root, { version: CURRENT, quick: true, clock: { rehearsalAt: '2026-12-09T06:00:00Z', cutAt: '2026-12-09T12:00:00Z', publishAt: NOW.toISOString() } }, NOW, plan);
  markDone(root, CURRENT, 'publish', 'OP', 'synthetic publish-complete', NOW, plan);
  const deps: ExecDeps = {
    stateRoot: root, planOptions: plan, now: () => NOW, mode: () => 'shadow', probes: {} as ExecDeps['probes'],
    detect: async () => null, start: () => 1, alive: () => false, post: () => 'sim',
    flipBoard: () => ({ kind: 'flipped', current: NEXT, previous: CURRENT }),
    boardCells: () => board().map((c) => c.id),
  };
  await tickRelease(CURRENT, deps);
  return { activation: readLedger(root, CURRENT).find((x) => x.kind === 'roster-activation'), flip: loadRun(root, CURRENT)?.steps['board-flip'] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RELEASE-ROSTER-NEXT-AUTO-PROOF',
  title: 'Publish activates the next board roster rank for work next',
  async run({ universeRoot, recorder }) {
    // C1 · C2 · E2 — rank prepared for NEXT (with a cell that moved off the board) before CURRENT's rank is rewritten.
    const a = join(universeRoot, 'prepared');
    mkdirSync(a, { recursive: true });
    writeRoster(a, { version: NEXT, cells: ['NEXT-B', 'GONE', 'NEXT-A'], by: 'OP', nowMs: NOW.getTime() });
    writeRoster(a, { version: CURRENT, cells: ['CURRENT'], by: 'OP', nowMs: NOW.getTime() });
    const both = { current: rosterRank(readRoster(a), CURRENT)?.get('CURRENT'), next: rosterRank(readRoster(a), NEXT)?.get('NEXT-B') };
    recorder.event('roster.ledger', both);
    if (both.current !== 0 || both.next !== 0 || readRoster(a)?.version !== CURRENT) return fail('C1: one row per version', both);
    const pub = await publish(a);
    const order = pullOrder(a);
    recorder.event('release.publish', { activation: pub.activation, flip: pub.flip, order });
    if (pub.flip?.status !== 'done' || readRoster(a)?.version !== NEXT) return fail('C2: publish did not activate the next rank', pub);
    if (JSON.stringify(order) !== JSON.stringify(['NEXT-B', 'NEXT-A'])) return fail('C2: work next does not follow the next rank', order);
    if (rosterRank(readRoster(a), CURRENT)?.get('CURRENT') !== 0) return fail('C1: the published board rank row was lost', readRoster(a));
    if (JSON.stringify(pub.activation?.missing) !== '["GONE"]' || !(pub.flip.warnings ?? []).some((w) => w.includes('GONE'))) return fail('E2: off-board id not reported', pub);

    // C3 — no rank for NEXT, but its cells came over from CURRENT at the cut: OP's order for CURRENT still holds, before BRD's list.
    const c = join(universeRoot, 'carried');
    mkdirSync(c, { recursive: true });
    const realNow = Date.now(), day = 86_400_000;
    writeRoster(c, { version: CURRENT, cells: ['CURRENT', 'NEXT-B', 'NEXT-A'], by: 'OP', nowMs: realNow - day });
    const carried = pullOrder(c);
    writeRoster(c, { version: NEXT, cells: ['NEXT-A', 'BRD-ONLY'], by: 'BRD', nowMs: realNow });
    const overBrd = [...rosterRank(readRoster(c), NEXT)?.keys() ?? []];
    writeRoster(c, { version: CURRENT, cells: ['NEXT-B'], by: 'OP', nowMs: realNow - 4 * day });
    const expired = [...rosterRank(readRoster(c), NEXT)?.keys() ?? []];
    writeRoster(c, { version: NEXT, cells: ['NEXT-A'], by: 'OP', nowMs: realNow });
    writeRoster(c, { version: CURRENT, cells: ['NEXT-B'], by: 'OP', nowMs: realNow });
    const own = [...rosterRank(readRoster(c), NEXT)?.keys() ?? []];
    // a row dated ahead of the clock does not carry, and a policy file written before carry_days keeps every other rule and never carries
    const early = [...rosterRank({ version: CURRENT, cells: ['NEXT-B'], by: 'OP', at: new Date(realNow + day).toISOString() }, NEXT, realNow)?.keys() ?? []];
    const text = readFileSync(pullPolicyPath(), 'utf8'), shipped = parsePullPolicy(text), old = parsePullPolicy(text.replace(/, carry_days: \d+/, ''));
    const oldFile = { carryDays: old.roster?.carryDays, same: JSON.stringify({ ...old, roster: { ...old.roster, carryDays: 0 } }) === JSON.stringify({ ...shipped, roster: { ...shipped.roster, carryDays: 0 } }) };
    recorder.event('roster.carried', { carried, overBrd, expired, own, early, oldFile });
    if (early.length || oldFile.carryDays !== 0 || !oldFile.same) return fail('C3: a row dated ahead carried over, or an old policy file changed the rules', { early, oldFile });
    if (JSON.stringify([carried, overBrd, expired, own]) !== JSON.stringify([['NEXT-B', 'NEXT-A'], ['CURRENT', 'NEXT-B', 'NEXT-A', 'BRD-ONLY'], ['NEXT-A', 'BRD-ONLY'], ['NEXT-A']]))
      return fail('C3: the order of the board before did not carry over', { carried, overBrd, expired, own });

    // E1 — no pre-written rank for NEXT: publish completes, work next falls back to priority.
    const b = join(universeRoot, 'unprepared');
    mkdirSync(b, { recursive: true });
    writeRoster(b, { version: CURRENT, cells: ['CURRENT'], by: 'OP', nowMs: NOW.getTime() });
    const bare = await publish(b);
    const fallback = pullOrder(b);
    recorder.event('release.publish-no-rank', { activation: bare.activation, order: fallback });
    if (bare.flip?.status !== 'done' || bare.activation?.outcome !== 'missing') return fail('E1: publish without a rank did not complete cleanly', bare);
    if (JSON.stringify(fallback) !== JSON.stringify(['NEXT-A', 'NEXT-B'])) return fail('E1: no-rank fallback is not priority order', fallback);
    return { ok: true };
  },
}];
