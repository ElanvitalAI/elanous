// STAGE-TABLE-REAL-CAUSE: the park rows say «check queued», but the checks behind them ended or found no server. The table names that and its owner.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STAGE-TABLE-REAL-CAUSE',
  title: 'The stage table says why the work waits and who can take that reason away',
  async run({ universeRoot: root, recorder }) {
    const now = Date.parse('2026-12-22T19:00:00Z'), at = (min: number) => new Date(now - min * 60_000).toISOString();
    const put = (file: string, rows: object[]) => { mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), rows.map(r => JSON.stringify(r)).join('\n') + '\n'); };
    const key = (n: number) => `cheap-check-${String(n).padStart(16, '0')}`;
    const tick = (status: (n: number) => object | null, main = true) => {
      // 1–5 wait for a check · 6 reached main by another door · 7 failed its review
      put('land-graph/train.jsonl', [{ at: at(600), event: 'train.compose' }, ...[1, 2, 3, 4, 5, 6].map(pr => ({ at: at(50), event: 'train.parked', pr, why: `hold: ${key(pr)} queued` })),
        { at: at(40), event: 'train.parked', pr: 7, why: 'review hold (queued): review fail by terra on this head' }]);
      for (const n of [1, 2, 3, 4, 5, 6]) if (!status(n)) rmSync(join(root, `gate-desk/jobs/${key(n)}.json`), { force: true }); else put(`gate-desk/jobs/${key(n)}.json`, [{ schema: 1, key: key(n), kind: 'cheap-check', by: 'land-train', params: {}, attempt: 1, timeoutMin: 15, submittedAt: at(50), queuedAt: at(50), updatedAt: at(50), ...status(n) }]);
      put('gate-desk/events.jsonl', [{ at: at(600), ev: 'scale' }, ...[1, 2, 3].map(n => ({ at: at(2), ev: 'placement', key: key(n), chosen: null, skipped: { a: 'room-0', b: 'room-0', c: 'overloaded' } }))]);
      const t = stageCapacityTick(root, now, 50, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 1, landsPerHour: 0, trainQueue: 20, output: { pulls: () => [], git: () => main ? `${'6'.padStart(40, '0')}\tFix (#6)` : null } });
      return t.stages.find(s => s.id === 'land')!.why.split(' · 까닭 ')[1];
    };
    const seen = { noServer: tick(n => ({ status: n <= 3 ? 'queued' : 'done', result: { rc: 0 } })), passed: tick(() => ({ status: 'done', result: { rc: 0 } })), mainUnread: tick(() => ({ status: 'done', result: { rc: 0 } }), false),
      // job 2 is in a state nobody knows, the others have no file · 7: its review is not in the ledger
      noRecord: tick(n => n === 2 ? { status: 'sleeping' } : null) };
    recorder.event('table.cause', seen);
    const want = { noServer: '3/6 검사를 받을 서버가 없음(room-0 2 · overloaded 1) → GUARDIAN', passed: '5/6 검사는 통과했는데 다시 태우지 않음 → TRAIN-MANAGER', mainUnread: '6/7 검사는 통과했는데 다시 태우지 않음 → TRAIN-MANAGER [끝난 PR 이 섞였을 수 있음]',
      noRecord: '6/6 기록이 없어 모름 → 주인 모름' };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify({ seen, want }) };
  },
}];
