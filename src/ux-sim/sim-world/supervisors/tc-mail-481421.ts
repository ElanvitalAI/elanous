// Partial evidence: the synthetic incident request reaches the actual coordinator intake.
// This does not establish the state of the 0.4.24 board or the canonical HQ lease.
import assert from 'node:assert/strict';
import { intakeOrganMail, prescriptionsPath, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-481421',
  title: 'TC intake preserves the HAND-18 discrepancy request',
  async run(ctx) {
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    assert.ok(spec, 'TC organ must exist');
    const body = '[DSP (배정자) → TC] HAND-18 mail#480770: HAND-18 CLEAR-TYPECHECK-3F599EBDDDAF(mail#480770·msg#480993): 0.4.24 checklist items=[] 누락·HQ 정본 임대 불일치 및 main 재현/test universe 검증 경로 확인 필요';
    const message: OrganMail = { id: 481421, from: 'DSP', kind: 'request', body };
    let unread = true;
    let ackAttempts = 0;
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string; claim: string }> = [];
    const replies: number[] = [];
    const port: OrganMailPort = {
      unread: () => unread ? [message] : [],
      reply: (_to, _from, _body, id) => { replies.push(id); },
      ack: () => { if (++ackAttempts === 1) throw new Error('synthetic seen failure'); unread = false; },
      fileGoal: (cell, _title, owner, mail, ask, claim) => { filed.push({ cell, owner, mail, body: ask, claim }); return cell; },
    };
    const tick = () => intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-24T00:00:00Z'), port, undefined, undefined, () => new Set());
    tick();
    assert.equal(unread, true, 'failed seen must leave the request unread');
    tick();
    tick();
    assert.equal(unread, false);
    assert.equal(filed.length, 1, 'retry must not file a second cell');
    assert.equal(filed[0]?.cell, 'TC-MAIL-481421');
    assert.equal(filed[0]?.owner, 'TC');
    assert.equal(filed[0]?.mail, 481421);
    assert.equal(filed[0]?.body, body);
    assert.ok(filed[0]?.claim.includes('0.4.24 checklist items=[]'));
    assert.ok(filed[0]?.claim.includes('HQ 정본 임대 불일치'));
    assert.deepEqual(replies, [481421]);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, 'tc')).filter(r => r.id === 'tc:mail#481421');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, 'verified');
    ctx.recorder.event('tc-mail-481421.intake', { filed: filed.length, ackAttempts, status: rows[0]?.status });
    return { ok: true };
  },
}];
