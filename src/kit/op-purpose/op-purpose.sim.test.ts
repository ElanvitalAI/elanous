/**
 * OP-PURPOSE-ANCHOR-CONVENE scene — TEST universe (bun preload isolates ELANOUS_STATE_DIR · nothing touches the operating stores).
 * Synthetic facts are injected (situation.json KPI drop · fed-state OP mails · a real msg store) → the OP turn's prompt (the real
 * buildReplSystemPromptParts of a seats/OP session) leads its volatile part with the 3-axis block naming the liaison-map owner →
 * a turn that ends without the owner action is flagged (missed · next block «직전 누락» · fed kpi line) → a turn that mails the
 * owner with 원인·행동·기한 is actioned → the ratio moves. No shadow mode: the same live functions the repl calls.
 */
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UserConfig } from '../../user-config/types.js';
import { buildReplSystemPromptParts } from '../../repl/index.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { fedSnapshotDir } from '../../fed-observe/run-control.js';
import { fedStatePath, recordFact } from '../../fed-state/ledger.js';
import { fedKpi, formatFedKpi } from '../../fed-state/kpi.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { judgeOpPurposeTurn, liveOpPurposePolicy, opPurposeBlockForSeatTurn, readReadjustRows, resetOpPurposeCacheForTest } from './live.js';
import { OP_PURPOSE_HEADER } from './index.js';

const home = mkdtempSync(join(tmpdir(), 'op-purpose-scene-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));
mkdirSync(join(home, 'elanous-hq', 'seat-state', 'OP'), { recursive: true });
const cfg = { llm: {} } as UserConfig;
const OP_CWD = '/workspace/seats/OP';
const policy = liveOpPurposePolicy();
const stateRoot = elanousStateRoot();
const msgPath = join(home, 'msg.sqlite');

/** synthetic KPI drop: lands 4/20 · greens 6/10 · every other measured stage meets its want → the bottleneck is 착지 → TRAIN-MANAGER. */
function injectDrop(at: Date): void {
  const dir = fedSnapshotDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'situation.json'), JSON.stringify({ at: at.toISOString(), landsPerH: 4, greensPerH: 6, targets: { lands_per_hour: 20, greens_per_hour: 10 },
    slots: 2, readyPrs: 20, idleHands: 0, blockedHands: 0, blockedBy: {}, readyCells: 20, awaitingPregate: 0, judgeWaitMin: null, openIncidents: 1, reviewWaiting: null, reviewSlots: null }));
}

describe('scene: synthetic KPI drop → OP wake prompt 3-axis block → readjust contract judged', () => {
  beforeEach(() => {
    resetOpPurposeCacheForTest();
    rmSync(join(stateRoot, policy.ledger), { force: true });
  });

  test('the OP turn prompt leads its volatile part with the 3-axis block (owner TRAIN-MANAGER) · a non-seat turn carries none', () => {
    const now = new Date();
    injectDrop(now);
    // OP inbound facts (the delivery axis): 3 mails in the hour, 2 through COS
    const fed = fedStatePath();
    rmSync(fed, { force: true });
    for (const from of ['COS', 'COS', 'TC']) recordFact({ type: 'mail', state: 'post', from, to: 'OP', source: 'scene' }, fed);
    const parts = buildReplSystemPromptParts({ cfg, enabledToolNames: undefined, cwd: OP_CWD, sessionId: 'scene-1', seatBootDeps: { home, env: {} } });
    const first = parts.volatile[0] ?? '';
    expect(first.startsWith(OP_PURPOSE_HEADER)).toBe(true);
    expect(first).toContain('- KPI: 착지 4/20h ↓ · 초록 6/10h ↓ · 병목 단계 = 착지 → 주인 TRAIN-MANAGER');
    expect(first).toContain('- 전달 구조: OP 수신 3/h (1h 3통) · COS 경유 67%');
    expect(first).toContain("① 병목 주인 TRAIN-MANAGER(착지)에게 소집·배정 우편 `eln msg post --from OP --to TRAIN-MANAGER --kind request --body '원인=… · 행동=… · 기한=…'`");
    expect(readReadjustRows(stateRoot, policy).map((r) => [r.seat, r.session, r.stage, r.owner, r.outcome])).toEqual([['OP', 'scene-1', '착지', 'TRAIN-MANAGER', 'pending']]);
    const plain = buildReplSystemPromptParts({ cfg, enabledToolNames: undefined, cwd: '/workspace/user', sessionId: 'scene-x', seatBootDeps: { home, env: {} } });
    expect(plain.volatile.join('\n')).not.toContain(OP_PURPOSE_HEADER);
  });

  test('a turn that ends on a single item (no owner action · no reason) is flagged → next block «직전 누락» → fed kpi miss line', () => {
    const t0 = new Date();
    injectDrop(t0);
    opPurposeBlockForSeatTurn('OP', 'scene-2', { now: t0, msgStorePath: msgPath });
    const judged = judgeOpPurposeTurn('OP', 'scene-2', 'passive-results 행 3건 처리 · resource-opt RX 1건 승인', { now: new Date(t0.getTime() + 60_000), msgStorePath: msgPath });
    expect(judged.map((r) => [r.owner, r.outcome])).toEqual([['TRAIN-MANAGER', 'missed']]);
    resetOpPurposeCacheForTest();
    const next = opPurposeBlockForSeatTurn('OP', 'scene-3', { now: new Date(t0.getTime() + 120_000), msgStorePath: msgPath });
    expect(next).toContain('- ⚠ 직전 누락: ');
    expect(next).toContain('착지→TRAIN-MANAGER (착지 4/20 · 초록 6/10) — 조치도 «조치 없음:» 도 없이 끝났다 · 이번 턴에 닫아라');
    const k = fedKpi({ now: new Date(t0.getTime() + 180_000), gitLands: false });
    expect(k.opReadjust?.missed).toBe(1);
    expect(formatFedKpi(k)).toContain('OP readjust (kpi_drop_actioned_ratio): 0% (0/1) · actioned 0 · no-action 0 · missed 1');
  });

  test('a turn that mails the owner 원인·행동·기한 is actioned (msg store) · the same stage→owner is then quiet · the ratio moves', () => {
    const t0 = new Date();
    injectDrop(t0);
    opPurposeBlockForSeatTurn('OP', 'scene-4', { now: t0, msgStorePath: msgPath });
    const store = openMsgStore(msgPath);
    let id = 0;
    try {
      id = store.post({ from: 'OP', to: 'TRAIN-MANAGER', body: '원인=핫파일 직렬 대기 4건 · 행동=hot lane 1칸 추가·재pregate · 기한=15분' }).id;
    } finally { store.close(); }
    const judged = judgeOpPurposeTurn('OP', 'scene-4', 'TRAIN-MANAGER 에 소집 우편을 보냈다', { now: new Date(t0.getTime() + 60_000), msgStorePath: msgPath });
    expect(judged.map((r) => [r.outcome, r.ref])).toEqual([['actioned', `msg:${id}`]]);
    resetOpPurposeCacheForTest();
    const next = opPurposeBlockForSeatTurn('OP', 'scene-5', { now: new Date(t0.getTime() + 120_000), msgStorePath: msgPath });
    expect(next).toContain(`- ⚖ 재조정: 착지→TRAIN-MANAGER 조치됨 `);
    expect(next).not.toContain('⚖ 재조정 계약');
    const k = fedKpi({ now: new Date(t0.getTime() + 180_000), gitLands: false });
    expect([k.opReadjust?.actioned, k.opReadjust?.ratio]).toEqual([1, 1]);
  });
});
