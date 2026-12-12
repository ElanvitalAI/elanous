import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { livePullPolicy } from '../../../kit/work-pull/index.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext } from '../../../steward/space/work-next.js';
import { addPullHints, liveWorkNextDeps, PULL_HINT_TTL_MIN, readPriorityOrder } from '../../../steward/space/work-next-cli.js';
import type { SimWorldScenario } from '../types.js';

const SEAT = 'HAND-5';
const V = '0.4.12';

export function pullBeforeReadingMail(root: string, now: number, hint: 'fresh' | 'expired' | 'other-seat' | 'blocked') {
  setElanousConfigDir(root);
  try {
    addItem(V, { id: 'ASSIGNED', title: 'DSP assignment', priority: 'P1', reserve: true, doneCriterion: 'Assignment complete' });
    addItem(V, { id: 'POOL', title: 'Ordinary pool cell', priority: 'P0', doneCriterion: 'Pool cell complete' });
    const hintedAt = hint === 'expired' ? now - PULL_HINT_TTL_MIN * 60_000 : now;
    // The DSP write has landed, but the hand has not opened its assignment mail.
    addPullHints(root, [{ cell: 'ASSIGNED', seat: hint === 'other-seat' ? 'HAND-OTHER' : SEAT }], 'DSP', hintedAt);
    const ctx = { ...liveWorkNextContext(now), priority: () => readPriorityOrder(root) };
    const wiring = liveWorkNextDeps(SEAT, { version: V, ctx });
    const result = workNext(SEAT, {
      now: () => now, version: V, cells: () => listChecklist(V).items,
      scopeOf: () => 'OP', lastActiveMs: () => undefined, policy: () => livePullPolicy().policy,
      priorityOrder: wiring.priorityOrder, hintOf: wiring.hintOf,
      blockOf: cell => hint === 'blocked' && cell.id === 'ASSIGNED' ? 'blocked' : undefined,
      swap: (id, input) => swapOwnerIf(V, id, input),
    });
    return { code: result.code, cell: 'cell' in result ? result.cell?.id : undefined,
      owned: listChecklist(V).items.filter(c => c.owner === SEAT).map(c => c.id) };
  } finally {
    resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-PUSH-ASSIGN-VS-WORK-PULL',
  title: 'A hand pulls its DSP assignment before opening the mail',
  async run(ctx) {
    const now = Date.parse('2026-12-11T20:00:00Z') + ctx.seed * 60_000;
    for (const hint of ['fresh', 'expired', 'other-seat', 'blocked'] as const) {
      ctx.recorder.step(hint);
      const result = pullBeforeReadingMail(`${ctx.universeRoot}/${hint}`, now, hint);
      ctx.recorder.event('work-next.claim', { hint, ...result });
      const expected = hint === 'fresh' ? 'ASSIGNED' : 'POOL';
      if (result.code !== 0 || result.cell !== expected || result.owned.join(',') !== expected) {
        return { ok: false, diff: `${hint}: expected one claim of ${expected}, got ${JSON.stringify(result)}` };
      }
    }
    return { ok: true };
  },
}];
