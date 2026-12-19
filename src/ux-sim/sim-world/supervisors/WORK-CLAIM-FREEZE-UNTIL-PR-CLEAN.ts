// WORK-CLAIM-FREEZE-UNTIL-PR-CLEAN (0.4.20 P0 · CEO 12-19 17:1x «오늘 로스터는 얼려서 내일 할 일로 · 오늘은 기존 PR 처리만»). Live shape:
// 413 open PRs (goal ≤ 150) · the fleet conductor retired, yet `eln work next` kept claiming new roster cells — no switch.
// The scene runs the CLI's own entry points: `eln work freeze` (runWorkFreezeCli → the real ops-value door) and `eln work next`'s
// liveWorkNext (the board walk runWorkNextCli calls · liveWorkNextDeps over liveWorkNextContext — only the external reads are the universe's: open-PR rows · receipts · verdicts ·
// lanes · panes) on the real checklist ledger of an isolated config dir.
// World: NEW-1..3 · LAND-REPAIR-777 · ADOPT-1 (a DRAFT PR whose author went quiet 5 h ago) · ADOPT-2 (a ready PR updated now).
//   ① freeze on → an off-area hand gets «동결 중 · PR 수리 일 없음» (seat-area guard holds) · HAND-1 takes LAND-REPAIR-777 ·
//     HAND-2 adopts ADOPT-1's draft PR · HAND-3 gets the frozen empty answer (ADOPT-2's author holds it · NEW-* never offered)
//   ② freeze off (the CLI door) → HAND-3 claims a NEW cell
// Kill switch (the repair off → RED): CLAIM_FREEZE_MUTATE=off — the wiring without the freeze port claims a NEW cell under the freeze.
import { strict as assert } from 'node:assert';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem } from '../../../release-loop/checklist.js';
import { liveWorkNext, liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { liveClaimFreezePolicy, runWorkFreezeCli } from '../../../kit/work-pull/claim-freeze-live.js';
import { liveWorkNextDeps } from '../../../steward/space/work-next-cli.js';
import { workNext, type WorkNextDeps } from '../../../steward/space/work-next.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const V = '9.9.21';
const NEW = ['NEW-1', 'NEW-2', 'NEW-3'];
const HOUR = 3_600_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORK-CLAIM-FREEZE-UNTIL-PR-CLEAN', title: '새 칸 동결 → PR 수리 일만(LAND-REPAIR · 주인 없는 draft PR 이어받기) · 기존 가드 유지 · off 로 복귀',
  async run(ctx) {
    const root = ctx.universeRoot;
    const mutate = process.env.CLAIM_FREEZE_MUTATE ?? '';
    const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      for (const id of NEW) addItem(V, { id, title: id, priority: 'P0', doneCriterion: `${id} done` });
      addItem(V, { id: 'LAND-REPAIR-777', title: 'LAND-REPAIR-777 repair #777', priority: 'P1', doneCriterion: '#777 lands' });
      addItem(V, { id: 'ADOPT-1', title: 'ADOPT-1', priority: 'P2', doneCriterion: 'ADOPT-1 done' });
      addItem(V, { id: 'ADOPT-2', title: 'ADOPT-2', priority: 'P2', doneCriterion: 'ADOPT-2 done' });
      const now = Date.now();
      const pr = (n: number, cell: string, draft: boolean, updatedMs: number) => ({ number: n, headRefOid: `${String(n).padStart(4, '0')}${'a'.repeat(36)}`, headRefName: `TC-H-9/${cell}`, title: `[TC] ${cell}`, body: '', isDraft: draft, updatedAt: new Date(updatedMs).toISOString(), createdAt: new Date(updatedMs).toISOString() });
      const io = { readOpenPrs: () => [pr(9001, 'ADOPT-1', true, now - 5 * HOUR), pr(9002, 'ADOPT-2', false, now)], receipts: () => [], verdicts: () => [], lanes: () => undefined, active: () => new Map<string, number>() };
      const pull = (seat: string, over: Partial<WorkNextDeps> = {}) => {
        const wiring = liveWorkNextDeps(seat, { version: V, ctx: liveWorkNextContext(Date.now(), io) });
        return workNext(seat, { ...wiring, ...(mutate === 'off' ? { claimFreeze: undefined } : {}), ...over }, { handPull: true });
      };
      // the exact function `eln work next` (runWorkNextCli) calls — the board walk over liveWorkNextDeps (mutation: the port-less wiring)
      const cliPull = (seat: string) => (mutate === 'off' ? pull(seat) : liveWorkNext(seat, { version: V, ctx: liveWorkNextContext(Date.now(), io) }));

      // ── ① freeze on through the CLI door (one ops-value ledger row) ──────────────────────────────────────────────────
      const out: string[] = [];
      assert.equal(await runWorkFreezeCli('on', { by: 'OP', why: 'sim: CEO 12-19 기존 PR 처리만' }, (l) => out.push(l)), 0);
      assert.equal(liveClaimFreezePolicy().enabled, true, 'ledger overlay reads the freeze on');
      assert.match(out.join('\n'), /work freeze ON/u);

      const offArea = pull('HAND-0', { seatFit: () => ({ ok: false }) });
      ctx.recorder.event('off-area', { code: offArea.code, line: offArea.line });
      if (offArea.code === 0 && NEW.includes(offArea.cell.id)) return simWorldFailure(`frozen: HAND-0 claimed ${offArea.cell.id}`, 'work next has no freeze switch');
      assert.equal(offArea.code, 3, `off-area hand: ${offArea.line}`);
      assert.match(offArea.line, /동결 중 · PR 수리 일 없음/u);
      assert.match(offArea.code === 3 ? offArea.breakdown ?? '' : '', /off-area/u);

      const p1 = cliPull('HAND-1');
      const p2 = cliPull('HAND-2');
      const p3 = cliPull('HAND-3');
      ctx.recorder.event('frozen-pulls', { pulls: [p1, p2, p3].map((r) => `${r.code}:${'cell' in r ? r.cell.id : '-'}`) });
      const newClaims = [p1, p2, p3].filter((r) => r.code === 0 && NEW.includes(r.cell.id));
      if (newClaims.length) return simWorldFailure(`frozen: new cells claimed ${newClaims.map((r) => ('cell' in r ? r.cell.id : '')).join(', ')}`, 'work next has no freeze switch');
      assert.equal(p1.code === 0 && p1.cell.id, 'LAND-REPAIR-777', `repair lane claimed: ${p1.line}`);
      assert.match(p1.code === 0 ? p1.freeze ?? '' : '', /동결 중 · PR 수리 일 — land repair lane/u);
      assert.equal(p2.code === 0 && p2.cell.id, 'ADOPT-1', `ownerless draft PR adopted: ${p2.line}`);
      assert.match(p2.code === 0 ? p2.freeze ?? '' : '', /adopt ownerless PR #9001/u);
      assert.equal(p3.code, 3, `nothing left: ${p3.line}`); assert.match(p3.line, /동결 중 · PR 수리 일 없음/u);

      // ── ② freeze off (manual release) → the normal pull ──────────────────────────────────────────────────────────
      assert.equal(await runWorkFreezeCli('off', { by: 'OP' }, (l) => out.push(l)), 0);
      assert.equal(liveClaimFreezePolicy().enabled, false);
      const after = cliPull('HAND-3');
      ctx.recorder.event('after-off', { code: after.code, cell: 'cell' in after ? after.cell.id : null });
      assert.equal(after.code, 0, after.line); assert.ok(after.code === 0 && NEW.includes(after.cell.id), 'off: a new cell is claimed again');
      return { ok: true };
    } catch (e) {
      return simWorldFailure(String(e instanceof Error ? e.stack ?? e.message : e), 'claim freeze scene');
    } finally {
      if (prev) setElanousConfigDir(prev, source); else resetElanousConfigDir();
    }
  },
}];
