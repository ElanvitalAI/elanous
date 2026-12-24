// Partial evidence: intake preserves the request. Filing a goal does not resolve the review or push a PR head.
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { intakeOrganMail, liveOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ask = 'review-must-open: PR #47899 head f224bb2bf09d5e9465038be367445b7b2cff070a review FAIL must 2 → review-rounds: resolve the open findings and push a new head before pregate.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-486070',
  title: 'Review findings request reaches TC intake without losing its boundary',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'mail.sqlite');
    const initial = new MsgStore(path); initial.close();
    const db = new Database(path);
    db.query("INSERT OR REPLACE INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 486069)").run();
    db.close();
    const store = new MsgStore(path);
    const sent = store.post({ from: 'REVIEW-ROUNDS', to: 'TC', kind: 'request', body: ask });
    store.close();
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec || sent.id !== 486070) return simWorldFailure('Synthetic request not created');
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string; claim: string }> = [];
    const port = { ...liveOrganMail(path), fileGoal: (cell: string, _title: string, owner: string, mail: number | string, body: string, claim: string) => {
      filed.push({ cell, owner, mail, body, claim }); return cell;
    } };
    const now = new Date('2026-12-24T00:00:00Z');
    const first = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const replay = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const goal = filed[0];
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || replay.read !== 0 || filed.length !== 1 ||
        goal?.cell !== 'TC-MAIL-486070' || goal.owner !== 'TC' || goal.mail !== 486070 || goal.body !== ask ||
        !goal.claim.includes('PR #47899 head f224bb2bf09d5e9465038be367445b7b2cff070a review FAIL must 2') ||
        !goal.claim.includes('resolve the open findings and push a new head before pregate'))
      return simWorldFailure('Request was not filed once with its complete boundary', JSON.stringify({ first, replay, filed }));
    ctx.recorder.event('mail-intake', { filed: 1, reviewResolution: 'unmeasured', pushedHead: 'unmeasured' });
    return { ok: true };
  },
}];
