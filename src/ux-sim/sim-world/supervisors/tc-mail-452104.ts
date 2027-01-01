import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { intakeOrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-452104',
  title: 'TC incident mail preserves evidence gaps and authority boundaries',
  async run(ctx) {
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return simWorldFailure('TC organ unavailable');
    let unread = true;
    let goal = '';
    let filed = '';
    const port: OrganMailPort = {
      unread: () => unread ? [{ id: 452104, from: 'COS', kind: 'request', intent: 'request', originKind: 'human',
        body: '[COS → TC] GUARDIAN mail#452077: relay host-revive unanswered; spot-fleet failures #48157. 16 reported, 12 visible. OP decides access policy and budget; GUARDIAN authenticates LLM credentials.' }] : [],
      reply: () => {},
      ack: () => { unread = false; },
      fileGoal: (cell, _title, _owner, _mail, body) => { filed = cell; goal = body; return cell; },
    };
    const result = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-23T12:00:00Z'), port, undefined, undefined, () => new Set());
    const row = readRx(prescriptionsPath(ctx.universeRoot, spec.id)).find(r => r.id === 'tc:mail#452104');
    if (result.read !== 1 || filed !== '' || !unread || row?.status !== 'open' || row.actor !== 'DSP' || row.door !== 'fleet-goal' || !row.why?.startsWith('Human request remains with its owner')) return simWorldFailure(`human request was not retained: ${JSON.stringify({ result, filed, unread, row })}`);
    if (result.read !== 1 || filed !== '') return simWorldFailure(`unknown-cause mail was unexpectedly filed: ${result.read} ${filed}`);

    let knownUnread = true;
    let knownGoal = '';
    let knownFiled = '';
    const knownPort: OrganMailPort = {
      unread: () => knownUnread ? [{ id: 452104, from: 'COS', kind: 'request', intent: 'request', refs: ['incident:supply-hole:SOLAR-OPTIMIZE'],
        body: '[COS → TC] GUARDIAN mail#452077: relay host-revive unanswered; spot-fleet failures #48157. 16 reported, 12 visible. OP decides access policy and budget; GUARDIAN authenticates LLM credentials.' }] : [],
      reply: () => {},
      ack: () => { knownUnread = false; },
      fileGoal: (cell, _title, _owner, _mail, body) => { knownFiled = cell; knownGoal = body; return cell; },
    };
    const knownRoot = resolve(ctx.universeRoot, 'known-cause');
    const known = intakeOrganMail(spec, 'tc-super-agent', knownRoot, new Date('2026-12-23T12:00:00Z'), knownPort, undefined, undefined, () => new Set());
    if (known.read !== 1 || knownFiled !== 'TC-CAUSE-SOLAR-OPTIMIZE-1') return simWorldFailure(`known-cause mail was not filed: ${known.read} ${knownFiled}`);
    goal = knownGoal;
    filed = knownFiled;
    if (!goal.includes('only 12 are visible') || !goal.includes('four unavailable items as unknown')) return simWorldFailure('missing discrepancy and unknown-items guidance');
    if (!goal.includes('six source_tree_fresh failures') || !goal.includes('does not establish the current fleet state or the cause')) return simWorldFailure('missing qualified historical findings');
    if (!goal.includes('remeasure the original host probe and relay path') || !goal.includes('verify recovery before claiming success')) return simWorldFailure('missing recovery and verification guidance');
    if (!goal.includes('Access-policy and budget changes require OP decisions') || !goal.includes('LLM credential authentication belongs to GUARDIAN')) return simWorldFailure('missing authority boundaries');
    if (!goal.includes('unresolved blockers') || !goal.includes('missing evidence or permissions')) return simWorldFailure('missing blocker guidance');
    const record = readFileSync(resolve(import.meta.dir, '../../../../docs/conductor/TC-MAIL-452104-incident.md'), 'utf8');
    if (!record.includes('current incident state and relay root cause unverified') || !record.includes('the four-item difference is not evidence')) return simWorldFailure('incident record does not preserve unavailable evidence');
    if (!record.includes('six GCP spots failed `source_tree_fresh`') || !record.includes('9 > 8')) return simWorldFailure('incident record omits the qualified historical finding');
    if (!record.includes('OP only if access policy or budget must change') || !record.includes('GUARDIAN for LLM credential authentication')) return simWorldFailure('incident record omits decision owners');
    const repeat = intakeOrganMail(spec, 'tc-super-agent', knownRoot, new Date('2026-12-23T12:01:00Z'), knownPort, undefined, undefined, () => new Set());
    if (repeat.read !== 0) return simWorldFailure('known-cause mail was read twice');
    ctx.recorder.event('tc.incident.guidance', { filed });
    return { ok: true };
  },
}];
