import assert from 'node:assert/strict';
import { intakeOrganMail, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-491778',
  title: 'TC repairs the train manager outcome and replies with measured evidence',
  async run(ctx) {
    const spec = loadOrgans().find(organ => organ.name === 'tc')?.spec;
    assert.ok(spec, 'TC organ must exist');
    const message: OrganMail = {
      id: 491778, from: 'AUD', kind: 'request',
      body: '[OUTCOME-FAIL outcome:train-manager:2026-12-23T09:41:06.993Z] owner=TC; action=repair and reply with measured evidence; deadline=2026-12-23T10:41:06.993Z; score=49; Repeated action without effect; evidence={"land_per_hour":117}',
    };
    const replies: Array<{ to: string; body: string; id: number }> = [];
    const acknowledgements: number[] = [];
    const port: OrganMailPort = {
      unread: () => [message],
      reply: (to, _from, body, id) => { replies.push({ to, body, id }); },
      ack: (_to, id) => { acknowledgements.push(id); },
      fileGoal: id => id,
    };
    const tick = () => intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-23T09:42:00Z'), port, undefined, undefined, () => new Set());
    tick();
    tick();
    ctx.recorder.event('tc-mail-491778.observed', { replies, acknowledgements });
    assert.equal(replies.length, 1, 'repair and reply with measured evidence');
    assert.equal(replies[0]?.to, 'AUD');
    assert.equal(replies[0]?.id, 491778);
    if (!/land_per_hour/u.test(replies[0]!.body)) {
      return { ok: false, reason: 'reply lacks measured throughput', diff: 'Expected a reply reporting measured throughput; received a reply without land_per_hour.' };
    }
    assert.doesNotMatch(replies[0]!.body, /행동 없음/u, 'no action is not a repair');
    return { ok: true };
  },
}];
