import assert from 'node:assert/strict';
import { intakeOrganMail, prescriptionsPath, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-481421',
  title: 'TC preserves the HAND-18 discrepancy request without inventing a cause',
  async run(ctx) {
    const spec = loadOrgans().find(organ => organ.name === 'tc')?.spec;
    assert.ok(spec, 'TC organ must exist');
    // The available source is the description in #55492, not the full original message.
    const message: OrganMail = {
      id: 481421, from: 'DSP', kind: 'request',
      body: '[DSP (배정자) → TC] HAND-18 mail#480770: HAND-18 CLEAR-TYPECHECK-3F599EBDDDAF(mail#480770·msg#480993): 0.4.24 checklist items=[] 누락·HQ 정본 임대 불일치 및 main 재현/test universe 검증 경로 확인 필요',
    };
    const replies: Array<{ to: string; from: string; body: string; id: number }> = [];
    const goals: string[] = [];
    const acknowledgements: number[] = [];
    const port: OrganMailPort = {
      unread: () => [message],
      reply: (to, from, body, id) => { replies.push({ to, from, body, id }); },
      ack: (_address, id) => { acknowledgements.push(id); },
      fileGoal: id => { goals.push(id); return id; },
    };
    const now = new Date('2026-12-24T00:00:00Z');
    assert.throws(() => intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, {
      ...port, unread: () => { throw new Error('synthetic unread failure'); },
    }, undefined, undefined, () => new Set()), /synthetic unread failure/);
    assert.deepEqual(readRx(prescriptionsPath(ctx.universeRoot, 'tc')), []);
    assert.equal(replies.length, 0);
    assert.equal(goals.length, 0);
    assert.equal(acknowledgements.length, 0);
    const tick = () => intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port, undefined, undefined, () => new Set());
    tick();
    tick();
    const rows = readRx(prescriptionsPath(ctx.universeRoot, 'tc')).filter(row => row.id === 'tc:mail#481421');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, 'open');
    assert.equal(rows[0]?.symptom, '[DSP mail#481421] [DSP (배정자) → TC] HAND-18 mail#480770: HAND-18 CLEAR-TYPECHECK-3F599EBDDDAF(mail#480770·msg#480993): 0.4.24 checklist items=[] 누락·HQ 정본 임대 불일치 및 main 재현/test universe 검증 경로 확인 필요');
    assert.equal(rows[0]?.actor, 'DSP');
    assert.equal(rows[0]?.due, '2026-12-24T01:00:00.000Z');
    assert.equal(rows[0]?.door, 'fleet-goal');
    assert.equal(rows[0]?.why, 'cause not known');
    assert.deepEqual(goals, []);
    assert.deepEqual(acknowledgements, []);
    assert.equal(replies.length, 1);
    assert.equal(replies[0]?.to, 'DSP');
    assert.equal(replies[0]?.from, 'TC');
    assert.equal(replies[0]?.id, 481421);
    assert.match(replies[0]!.body, /행동 없음/);
    ctx.recorder.event('tc-mail-481421.intake', { rows: rows.length, status: rows[0]?.status, goals: goals.length, acknowledgements: acknowledgements.length, replies: replies.length });
    return { ok: true };
  },
}];
