// Partial proof: intake only; neither train repair, throughput nor final reply is established here.
import assert from 'node:assert/strict';
import { intakeOrganMail, prescriptionsPath, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494841', title: 'TC intake preserves the train manager outcome request',
  async run(ctx) {
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    assert.ok(spec, 'TC organ must exist');
    const body = '[OUTCOME-FAIL outcome:train-manager:2026-12-23T15:46:54.938Z] owner=TC; action=repair and reply with measured evidence; deadline=2026-12-23T16:46:54.938Z; score=49; Repeated action without effect; evidence={"land_per_hour":161}';
    const message: OrganMail = { id: 494841, from: 'AUD', kind: 'request', body };
    let unread = true, attempts = 0;
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string }> = [];
    const replies: number[] = [];
    const port: OrganMailPort = {
      unread: () => unread ? [message] : [],
      reply: (_to, _from, _body, id) => { replies.push(id); },
      ack: () => { if (++attempts === 1) throw new Error('synthetic seen failure'); unread = false; },
      fileGoal: (cell, _title, owner, mail, ask) => { filed.push({ cell, owner, mail, body: ask }); return cell; },
    };
    const tick = () => intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-23T15:47:00Z'), port, undefined, undefined, () => new Set());
    tick();
    assert.equal(unread, true, 'failed acknowledgement leaves mail unread');
    tick(); tick();
    assert.equal(unread, false);
    assert.deepEqual(filed, [{ cell: 'TC-MAIL-494841', owner: 'TC', mail: 494841, body: '[OUTCOME-FAIL outcome:train-manager:2026-12-23T15:46:54.938Z] owner=TC; action=repair and reply with measured evidence; deadline=2026-12-23T16:46:54.938Z; score=49; Repeated action without effect; evidence={"land_per_hour":161}' }]);
    assert.deepEqual(replies, [494841]);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, 'tc')).filter(r => r.id === 'tc:mail#494841');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, 'verified');
    ctx.recorder.event('tc-mail-494841.intake', { filed: filed.length, attempts, status: rows[0]?.status });
    return { ok: true };
  },
}];
