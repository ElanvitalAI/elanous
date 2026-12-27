import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { liveRegisterSupervised } from '../../../kit/supervised-graphs/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic mail and a synthetic missing-owner declaration, not the historical HQ receipt.
const body = '[COS (OP 비서실장) → TC] GUARDIAN mail#472549: GUARDIAN msg:472549 · graphs/triggers/auth-capability-restore.yaml 선언 대비 등록 행 없음. register-graph 1회 거절(no owner agent · red ops header); 선언 작성자와 등록 거절 원인 확인 요청. 권한 밖 변경은 OP 판단.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-472647', title: 'Registration investigation synthetic mail and refusal',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 472647, from: 'COS', kind: 'request', body };
    const goals: Array<{ id: string; owner: string; source: number; claim: string }> = [];
    let acked = false; let replies = 0;
    const port = ctx.recorder.wrapSeams({ unread: () => acked ? [] : [mail], reply: () => { replies++; }, ack: () => { acked = true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, _body: string, claim: string) => {
        goals.push({ id, owner, source, claim }); return id;
      } });
    const now = new Date('2026-12-24T03:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const mailRows = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).filter(r => r.id === 'tc:mail#472647');
    if (acked || replies || goals.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known'))
      return { ok: false, diff: 'Expected unread mail and one open row without a cell or reply' };

    const root = join(ctx.universeRoot, 'fixture');
    mkdirSync(join(root, 'graphs', 'triggers'), { recursive: true });
    writeFileSync(join(root, 'graphs', 'triggers', 'ghost.yaml'), "graph_id: ghost\nsupervisors:\n  - { ref: 'loop:nobody@1', role: primary }\nloop:\n  owner: OP\n  trigger:\n    cron: '*/5 * * * *'\n  goal:\n    kind: file-mtime\n    path: /tmp/x\n");
    const result = liveRegisterSupervised(root, join(root, 'state'), 'graphs/triggers/ghost.yaml');
    if (result.ok || !result.line.includes('owner supervisor nobody has no'))
      return { ok: false, diff: 'Missing synthetic owner must be refused by the real registration door' };
    ctx.recorder.event('tc-mail-472647.synthetic', { intake: 'filed-once', owner: 'refused' });
    return { ok: true };
  },
}];
