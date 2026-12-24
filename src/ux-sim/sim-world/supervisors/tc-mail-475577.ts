import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { intakeOrganMail, liveOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-475577',
  title: 'Route the blocked typecheck request once',
  async run(ctx) {
    const now = new Date('2026-12-24T00:00:00.000Z');
    const path = join(ctx.universeRoot, 'mail.sqlite');
    const initial = new MsgStore(path); initial.close();
    const db = new Database(path);
    db.query("INSERT OR REPLACE INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 475576)").run();
    db.close();
    const store = new MsgStore(path, { now: () => now });
    const body = '[HAND-104 → TC] BLOCKED CLEAR-TYPECHECK-83D989C55718: 계약 지정 src/ux-sim/sim-world/supervisors/GOAL-CLEAR-TYPECHECK-83D989C55718-PROOF.test.ts 부재, bun test exit 1. 전체 bunx tsgo --noEmit exit 1 (877 lines, PWA react 미설치 등), bunx tsc OOM exit 134. 기존 3개 미커밋 변경 보존, 관련 32개 테스트 통과. 증명 fixture 소유자에게 복구/계약 정정과 의존성 갖춘 검증 호스트 지정 요청. PR/pregate 미생성.';
    const sent = store.post({ from: 'HAND-104', to: 'TC', kind: 'request', body });
    store.close();
    const tc = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!tc || sent.id !== 475577) return { ok: false, reason: 'Synthetic message setup failed', diff: JSON.stringify({ id: sent.id, tc: !!tc }) };
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string }> = [];
    const port = { ...liveOrganMail(path), fileGoal: (cell: string, _title: string, owner: string, mail: number | string, text: string) => {
      filed.push({ cell, owner, mail, body: text }); return cell;
    } };
    const first = intakeOrganMail(tc, 'tc-super-agent', ctx.universeRoot, now, port);
    const replay = intakeOrganMail(tc, 'tc-super-agent', ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, 'tc'));
    const observed = { first, replay, filed, rows };
    ctx.recorder.event('tc-mail-475577.intake', observed);
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || replay.read !== 0 || filed.length !== 1
      || filed[0]?.cell !== 'TC-MAIL-475577' || filed[0]?.owner !== 'TC' || filed[0]?.mail !== 475577
      || filed[0]?.body !== body || !rows.some(r => r.id === 'tc:mail#475577' && r.status === 'verified')) {
      return { ok: false, reason: 'Blocked request was not filed exactly once with its original boundaries', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
