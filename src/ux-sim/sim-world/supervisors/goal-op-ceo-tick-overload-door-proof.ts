// OP-CEO-TICK-OVERLOAD-DOOR (C1 · E1 · U1): proves the OP CEO tick's hq-overload symptom observes the top 3 load causes
// (ssh-fallback, worktrees, tests-gates, file-watch, hand-tuis with stall evidence) and orders each cause's owner door, while standby promotion is ordered
// only for reboot or unresponsive HQ — never for load alone.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ceoTick, groupLoadCauses, loadMandate, type CeoFacts } from '../../../kit/op-mandate/index.js';
import { readTicks, runCeoTick, verifyTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

function fail(diff: string): { readonly ok: false; readonly diff: string } {
  return { ok: false, diff };
}

function sameList(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((v, i) => v === expected[i]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-OP-CEO-TICK-OVERLOAD-DOOR-PROOF',
    title: 'OP CEO tick hq-overload ranks top 3 load causes to owner doors; standby promotion only on reboot or unresponsive HQ',
    async run(ctx) {
      const promotePattern = /스탠바이 승격/u;
      const mandate = loadMandate();
      const baseHealthy: CeoFacts = {
        guardianDiagnosisAgeMin: 5,
        opThinkAgeMin: 3,
        guardian: { brainExhausted: false, turns: null, acts: null, harmful: null, ledgerSplit: null },
        hq: { loadPerCpu: 0.5, rebooting: false },
        elans: [],
        kpis: [{ name: 'lands_per_hour', stage: 'land', value: 50, target: 50 }],
        patterns: [],
        budgetOverrun: null,
      };

      // C1 (top 3 ranking across all 4 cause groups + matching owner doors + zero-cause fallback + standby promotion only on reboot/unresponsive)
      ctx.recorder.step('c1-top3-causes');
      const allFourCauses = groupLoadCauses(
        mandate.hq_overload,
        [
          { pcpu: 300, cmd: 'bun test --timeout 60000' },
          { pcpu: 220, cmd: '/opt/homebrew/bin/fswatch -r /Users/x/elanous-hq' },
          { pid: 9000, ppid: 1, pcpu: 240, cmd: '/usr/local/bin/eln --name tc' },
        ],
        [{ seat: 'OP', count: 164 }, { seat: 'TC', count: 12 }],
        [{ seat: 'TC', pid: 9000, kind: 'eln', stalled: true, working: false, idleMin: 30 }], // a stalled hand TUI (OP-ORDER-HAND-TUI-FALSE-STALE: only stall evidence makes a TUI a cause)
      );
      const c1Top3 = ceoTick({
        facts: { ...baseHealthy, hq: { loadPerCpu: 2.8, rebooting: false, causes: allFourCauses } },
        mandate,
        prev: [],
        nowMs: 1_765_296_000_000,
        version: '0.4.10',
      });
      const c1Pairs = (c1Top3.heal?.orders ?? []).map((o) => `${o.cause}:${o.owner}`);
      if (c1Top3.heal?.symptom !== 'hq-overload') {
        return fail(`C1 top3 expected symptom hq-overload, got ${c1Top3.heal?.symptom ?? 'null'}`);
      }
      if (!sameList(c1Pairs, ['worktrees:OP', 'tests-gates:GATE-DESK', 'file-watch:RUN-DOCTOR'])) {
        return fail(`C1 top3 expected ['worktrees:OP','tests-gates:GATE-DESK','file-watch:RUN-DOCTOR'], got ${JSON.stringify(c1Pairs)}`);
      }
      if ((c1Top3.heal?.orders ?? []).some((o) => promotePattern.test(o.argv.join(' ')))) {
        return fail('C1 top3 unexpectedly ordered standby promotion under load');
      }
      ctx.recorder.event('c1.top3_checked', { orders: c1Pairs });

      const handTuiTop = groupLoadCauses(
        mandate.hq_overload,
        [
          { pcpu: 150, cmd: 'bun run test:deterministic' },
          { pid: 9100, ppid: 1, pcpu: 420, cmd: '/usr/bin/codex -p seat' },
        ],
        [{ seat: 'OP', count: 50 }],
        [{ seat: 'HAND-04', pid: 9100, kind: 'codex', stalled: true, working: false, idleMin: 30 }],
      );
      const c1HandTui = ceoTick({
        facts: { ...baseHealthy, hq: { loadPerCpu: 2.2, rebooting: false, causes: handTuiTop } },
        mandate,
        prev: [],
        nowMs: 1_765_296_001_000,
        version: '0.4.10',
      });
      const c1HandPairs = (c1HandTui.heal?.orders ?? []).map((o) => `${o.cause}:${o.owner}`);
      if (!sameList(c1HandPairs, ['hand-tuis:RUN-DOCTOR', 'tests-gates:GATE-DESK', 'worktrees:OP'])) {
        return fail(`C1 hand-tuis expected ['hand-tuis:RUN-DOCTOR','tests-gates:GATE-DESK','worktrees:OP'], got ${JSON.stringify(c1HandPairs)}`);
      }

      const c1NoCause = ceoTick({
        facts: { ...baseHealthy, hq: { loadPerCpu: 2.1, rebooting: false, causes: [] } },
        mandate,
        prev: [],
        nowMs: 1_765_296_002_000,
        version: '0.4.10',
      });
      if (c1NoCause.heal?.symptom !== 'hq-overload' || c1NoCause.heal?.owner !== 'GUARDIAN') {
        return fail(`C1 no-cause expected hq-overload:GUARDIAN, got ${c1NoCause.heal?.symptom}:${c1NoCause.heal?.owner}`);
      }
      if (promotePattern.test(c1NoCause.heal.argv.join(' '))) {
        return fail('C1 no-cause unexpectedly ordered standby promotion');
      }

      ctx.recorder.step('c1-promotion-only-unresponsive-or-reboot');
      const unrespRow = ceoTick({
        facts: { ...baseHealthy, hq: { loadPerCpu: 0.3, rebooting: false, unresponsive: true } },
        mandate,
        prev: [],
        nowMs: 1_765_296_003_000,
        version: '0.4.10',
      });
      if (
        unrespRow.heal?.symptom !== 'hq-unresponsive' ||
        unrespRow.heal?.owner !== 'GUARDIAN' ||
        !promotePattern.test(unrespRow.heal.argv.join(' ')) ||
        unrespRow.heal.orders !== undefined
      ) {
        return fail(`C1 unresponsive expected promotion without overload orders, got ${JSON.stringify(unrespRow.heal)}`);
      }

      const rebootRow = ceoTick({
        facts: { ...baseHealthy, hq: { loadPerCpu: 3.0, rebooting: true } },
        mandate,
        prev: [],
        nowMs: 1_765_296_004_000,
        version: '0.4.10',
      });
      if (
        rebootRow.heal?.symptom !== 'hq-reboot' ||
        rebootRow.heal?.owner !== 'GUARDIAN' ||
        !promotePattern.test(rebootRow.heal.argv.join(' ')) ||
        rebootRow.heal.orders !== undefined
      ) {
        return fail(`C1 reboot expected promotion without overload orders, got ${JSON.stringify(rebootRow.heal)}`);
      }
      ctx.recorder.event('c1.promotion_checked', {
        unresponsive: unrespRow.heal.symptom,
        reboot: rebootRow.heal.symptom,
      });

      // E1: load 2.7x cores driven by a file-watch daemon and 160+ worktrees → order goes to worktree owner for cleanup, not promotion
      ctx.recorder.step('e1-filewatch-and-worktrees-2.7x');
      const e1Causes = groupLoadCauses(
        mandate.hq_overload,
        [
          { pcpu: 180, cmd: '/opt/homebrew/bin/fswatch -r /Users/x/elanous-hq' },
          { pcpu: 40, cmd: 'node chokidar-cli src' },
          { pcpu: 30, cmd: 'bun test src/kit' },
          { pcpu: 20, cmd: '/usr/bin/codex -p seat' },
        ],
        [{ seat: 'OP', count: 164 }, { seat: 'TC', count: 12 }],
      );
      const e1Row = ceoTick({
        facts: { ...baseHealthy, hq: { loadPerCpu: 2.7, rebooting: false, causes: e1Causes } },
        mandate,
        prev: [],
        nowMs: 1_765_296_005_000,
        version: '0.4.10',
      });
      const e1Pairs = (e1Row.heal?.orders ?? []).map((o) => `${o.cause}:${o.owner}`);
      if (e1Row.heal?.symptom !== 'hq-overload' || e1Row.heal?.owner !== 'OP') {
        return fail(`E1 expected hq-overload owned by OP, got ${e1Row.heal?.symptom}:${e1Row.heal?.owner}`);
      }
      if (!sameList(e1Pairs, ['worktrees:OP', 'file-watch:RUN-DOCTOR'])) {
        return fail(`E1 expected ['worktrees:OP','file-watch:RUN-DOCTOR'], got ${JSON.stringify(e1Pairs)}`);
      }
      if (!e1Row.heal?.orders?.[0]?.order.includes('worktree 정리 — OP 자리 .claude/wt 164개')) {
        return fail(`E1 expected OP worktree cleanup order text, got ${e1Row.heal?.orders?.[0]?.order ?? 'missing'}`);
      }
      if (!e1Row.heal.argv.includes('OP')) {
        return fail(`E1 expected primary argv directed to OP, got ${JSON.stringify(e1Row.heal.argv)}`);
      }
      if (e1Row.heal.orders?.some((o) => promotePattern.test(o.argv.join(' ')))) {
        return fail('E1 unexpectedly ordered standby promotion');
      }
      if (e1Row.deviations.some((d) => d.symptom === 'hq-unresponsive' || d.symptom === 'hq-reboot')) {
        return fail('E1 unexpectedly recorded unresponsive/reboot deviation');
      }
      ctx.recorder.event('e1.overload_checked', { pairs: e1Pairs, owner: e1Row.heal.owner });

      // U1: synthetic overload sample with cause breakdown injected into the test universe (ctx.universeRoot)
      ctx.recorder.step('u1-live-tick-test-universe');
      const universeSeedRoot = join(ctx.universeRoot, `seed-${ctx.seed}-${ctx.engine}`);
      rmSync(universeSeedRoot, { recursive: true, force: true });
      mkdirSync(universeSeedRoot, { recursive: true });

      const diagnosisFiles = mandate.inputs.guardian_diagnosis?.files ?? [];
      const elanTickFiles = Object.values(mandate.inputs.elan_reports?.elans ?? {}).map((f) => `loop-agents/${f}`);
      for (const relPath of [...diagnosisFiles, ...elanTickFiles]) {
        const fullPath = join(universeSeedRoot, relPath);
        mkdirSync(dirname(fullPath), { recursive: true });
        writeFileSync(fullPath, '{}');
      }

      const nowMs = Date.now();
      const sentArgvs: string[][] = [];
      const row = await runCeoTick({
        root: universeSeedRoot,
        nowMs,
        version: '0.4.10',
        mandate,
        ports: {
          fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }),
          loadPerCpu: () => 2.7,
          hqCauses: (m) =>
            groupLoadCauses(
              m.hq_overload,
              [
                { pcpu: 300, cmd: 'bun run test:deterministic' },
                { pid: 9000, ppid: 1, pcpu: 220, cmd: '/usr/local/bin/eln --name tc' },
              ],
              [{ seat: 'OP', count: 170 }],
              [{ seat: 'TC', pid: 9000, kind: 'eln', stalled: true, working: false, idleMin: 30 }],
            ),
        },
        door: (argv) => {
          sentArgvs.push([...argv]);
          ctx.recorder.seam('op-mandate.door', { argv }, { rc: 0, out: 'ok' });
          return { rc: 0, out: 'ok' };
        },
      });

      const u1Pairs = (row.heal?.orders ?? []).map((o) => `${o.cause}:${o.owner}`);
      if (!sameList(u1Pairs, ['worktrees:OP', 'tests-gates:GATE-DESK', 'hand-tuis:RUN-DOCTOR'])) {
        return fail(`U1 expected ['worktrees:OP','tests-gates:GATE-DESK','hand-tuis:RUN-DOCTOR'], got ${JSON.stringify(u1Pairs)}`);
      }
      const expectedSentArgvs: readonly (readonly string[])[] = [
        [
          'msg',
          'post',
          '--from',
          'OP',
          '--to',
          'OP',
          '--kind',
          'request',
          '--body',
          '[OP · 오더 · 기한 30분 · 다음 틱 검증] worktree 정리 — OP 자리 .claude/wt 170개 · 착지·닫힌 가지부터 제거(eln git worktree remove) · 승격 아님 · HQ load/cpu 2.7 · causes worktrees@OP=170 · tests-gates=3 · hand-tuis@TC(9000 stalled)=2.2',
        ],
        [
          'msg',
          'post',
          '--from',
          'OP',
          '--to',
          'GATE-DESK',
          '--kind',
          'request',
          '--body',
          '[OP · 오더 · 기한 30분 · 다음 틱 검증] 본부 시험·게이트 3코어 — 원장 원격 호스트로 offload(eln offload run --remote · eln self gate --changed) · 본부 로컬 검사 0 · 승격 아님 · HQ load/cpu 2.7 · causes worktrees@OP=170 · tests-gates=3 · hand-tuis@TC(9000 stalled)=2.2',
        ],
        [
          'msg',
          'post',
          '--from',
          'OP',
          '--to',
          'RUN-DOCTOR',
          '--kind',
          'request',
          '--body',
          '[OP · 오더 · 기한 30분 · 다음 틱 검증] 손 TUI 2.2코어 — 멈춤 증거 세션만 정리: TC(9000 stalled) (정확한 PID · 턴 끝난 뒤 /exit) · 일하는 세션 제외 · 승격 아님 · HQ load/cpu 2.7 · causes worktrees@OP=170 · tests-gates=3 · hand-tuis@TC(9000 stalled)=2.2',
        ],
      ];
      if (
        sentArgvs.length !== expectedSentArgvs.length ||
        expectedSentArgvs.some((expected, i) => !sameList(sentArgvs[i] ?? [], expected))
      ) {
        return fail(`U1 expected literal sentArgvs ${JSON.stringify(expectedSentArgvs)}, got ${JSON.stringify(sentArgvs)}`);
      }
      if (sentArgvs.some((argv) => promotePattern.test(argv.join(' ')))) {
        return fail('U1 door orders unexpectedly included standby promotion');
      }
      if (row.rc !== 0) {
        return fail(`U1 expected rc 0, got ${String(row.rc)}`);
      }

      const persisted = readTicks(universeSeedRoot, mandate);
      const lastTick = persisted.at(-1);
      if (persisted.length !== 1 || !lastTick || lastTick.heal?.symptom !== 'hq-overload') {
        return fail(`U1 expected 1 persisted hq-overload tick row, got ${persisted.length}`);
      }
      const lastPairs = (lastTick.heal?.orders ?? []).map((o) => `${o.cause}:${o.owner}`);
      if (!sameList(lastPairs, ['worktrees:OP', 'tests-gates:GATE-DESK', 'hand-tuis:RUN-DOCTOR'])) {
        return fail(`U1 persisted orders mismatch: ${JSON.stringify(lastPairs)}`);
      }
      const verified = verifyTick(universeSeedRoot, mandate, nowMs, mandate.order_due_min);
      if (verified.outcome !== 'ok') {
        return fail(`U1 verifyTick expected outcome ok, got ${JSON.stringify(verified)}`);
      }

      ctx.recorder.event('simkit.metric', {
        overloadOrders: sentArgvs.length,
        promotionCount: 0,
        persistedTicks: persisted.length,
      });
      ctx.recorder.event('u1.live_tick_verified', { pairs: lastPairs, verifyOutcome: verified.outcome });

      return { ok: true };
    },
  },
];
