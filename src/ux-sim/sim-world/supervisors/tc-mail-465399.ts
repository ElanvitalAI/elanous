import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { intakeOrganMail, liveOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

// Reconstructed from the cell body, not the unavailable historical message or incident logs.
const body = '[DSP (배정자) → TC] ORCHESTRATOR mail#465330: 사건 steward-x:OP:9ca1e534d4cd · mail#465330: HAND-T12·T13·T14 work next가 잘못된 담당으로 거절한 기술 원인과 정상화 경로 확인 요청. DSP 담당 기한 05:50Z, 미해결 시 06:20Z OP 상향.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-465399', title: 'Preserve the routing incident investigation request',
  async run(ctx) {
    const now = new Date('2026-12-24T05:00:00Z');
    const path = join(ctx.universeRoot, 'mail.sqlite');
    const initial = new MsgStore(path); initial.close();
    const db = new Database(path);
    db.query("INSERT OR REPLACE INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 465398)").run();
    db.close();
    const store = new MsgStore(path, { now: () => now });
    const sent = store.post({ from: 'DSP', to: 'TC', kind: 'request', body });
    store.close();
    const tc = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!tc || sent.id !== 465399) return { ok: false, diff: 'Synthetic mail or TC organ setup failed' };
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string; claim: string }> = [];
    const port = { ...liveOrganMail(path), fileGoal: (cell: string, _title: string, owner: string, mail: number | string, text: string, claim: string) => {
      filed.push({ cell, owner, mail, body: text, claim }); return cell;
    } };
    const first = intakeOrganMail(tc, 'tc-super-agent', ctx.universeRoot, now, port);
    const replay = intakeOrganMail(tc, 'tc-super-agent', ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, 'tc'));
    ctx.recorder.event('tc-mail-465399.intake', { first, replay, filed, rows });
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || replay.read !== 0 || filed.length !== 1
      || filed[0]?.cell !== 'TC-MAIL-465399' || filed[0]?.owner !== 'TC' || filed[0]?.mail !== 465399
      || filed[0]?.body !== body || !rows.some(r => r.id === 'tc:mail#465399' && r.status === 'verified'))
      return { ok: false, diff: 'Synthetic request was not filed exactly once with its complete body' };
    if (!filed[0].claim.includes('steward-x:OP:9ca1e534d4cd') || !filed[0].claim.includes('HAND-T12·T13·T14')
      || !filed[0].claim.includes('기술 원인과 정상화 경로') || !filed[0].claim.includes('05:50Z')
      || !filed[0].claim.includes('06:20Z OP'))
      return { ok: false, diff: 'Incident, hands, investigation, deadline or escalation boundary was lost' };
    return { ok: true };
  },
}];
