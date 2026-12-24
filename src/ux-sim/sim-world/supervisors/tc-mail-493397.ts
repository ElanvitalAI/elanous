// Partial evidence: synthetic intake does not establish the historical host approval or incident resolution.
import assert from 'node:assert/strict';
import { intakeOrganMail, prescriptionsPath, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-493397',
  title: 'TC intake preserves the HAND-17 incident request',
  async run(ctx) {
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    assert.ok(spec, 'TC organ must exist');
    const body = 'FAIL-STRUCT-C3F2C716B49685166F2B-3387: 제가 승인 호스트 확인 전 실수로 MacStudioB1에서 eln sim run proof를 실행했습니다. setup에서 해당 장면 없음(0 scene, receipt 없음), 30초 timeout; 이후 시험 중단했습니다. 승인된 시험 호스트와 정확한 실행 경로를 확인 부탁드립니다. 원인 분석 중이며 소유권 중복 확인도 요청했습니다.';
    const message: OrganMail = { id: 493397, from: 'HAND-17', kind: 'request', body };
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
    assert.equal(filed[0]?.cell, 'TC-MAIL-493397');
    assert.equal(filed[0]?.owner, 'TC');
    assert.equal(filed[0]?.mail, 493397);
    assert.equal(filed[0]?.body, body);
    assert.ok(filed[0]?.claim.includes('MacStudioB1'));
    assert.ok(filed[0]?.claim.includes('소유권 중복'));
    assert.deepEqual(replies, [493397]);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, 'tc')).filter(r => r.id === 'tc:mail#493397');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, 'verified');
    ctx.recorder.event('tc-mail-493397.intake', { filed: filed.length, ackAttempts, status: rows[0]?.status });
    return { ok: true };
  },
}];
