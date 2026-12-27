import { intakeOrganMail, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { decideMainLineageLanding } from '../../../land-graph/main-lineage-repair.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const body = '[TRAIN-MANAGER → L0 TC] HAND-08 mail#483461: GitHub origin/main(636ff8ec · root 250d33e7) and existing lineage(2c5f98ad) have unrelated histories; pregate merge-main git exit=128(MAIN_MERGE_CONFLICT), lands 0 in 60 min, Main verification main_status_stale. Canonical main lineage and landing-blocking decision required.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-OTHER-5-REST-C2',
  title: 'Mail intake decides canonical main lineage and repairs unrelated histories',
  async run(ctx) {
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return simWorldFailure('TC organ missing');
    const box: OrganMail[] = [{ id: 484827, from: 'TRAIN-MANAGER', kind: 'request', body }];
    const filed: Array<{ cell: string; body: string; claim: string }> = [];
    const calls: string[] = [];
    const intakeDecisions: string[] = [];
    const port: OrganMailPort = {
      unread: address => address === 'TC' ? box.slice() : [], reply: () => {},
      ack: (_address, id) => { const i = box.findIndex(m => m.id === id); if (i >= 0) box.splice(i, 1); },
      mainLineageDecision: (mailBody, repairEnabled) => {
        const decision = decideMainLineageLanding(mailBody, repairEnabled, {
          repair: facts => { calls.push(`${facts.canonicalMain}|${facts.previousLineage}`); return { ok: repairEnabled, detail: 'repair trigger measured canonical main' }; },
        });
        intakeDecisions.push(`${decision.status}:${decision.repaired}`);
        return decision;
      },
      fileGoal: (cell, _title, _owner, _mail, goalBody, claim) => { filed.push({ cell, body: goalBody, claim }); return cell; },
    };
    const first = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-24T00:00:00Z'), port);
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || filed.length !== 1 || JSON.stringify(intakeDecisions) !== JSON.stringify(['GREEN:true'])) return simWorldFailure(`mail did not run the real landing decision: ${JSON.stringify(intakeDecisions)}`);
    if (!filed[0]!.body.startsWith(body) || !filed[0]!.body.includes('unrelated histories') || !filed[0]!.body.includes('MAIN_MERGE_CONFLICT')) return simWorldFailure('mail facts were not preserved');

    const decide = (enabled: boolean) => decideMainLineageLanding(body, enabled, {
      repair: facts => { calls.push(`${facts.canonicalMain}|${facts.previousLineage}`); return { ok: enabled, detail: 'repair trigger measured canonical main' }; },
    });
    const disabled = decide(false);
    const enabled = decide(true);
    const expectedDisabled = { status: 'RED', blocked: true, repaired: false, reason: 'unrelated histories block landing (repair disabled)' };
    const expectedEnabled = { status: 'GREEN', blocked: false, repaired: true, reason: 'canonical main lineage restored: repair trigger measured canonical main' };
    if (JSON.stringify(disabled) !== JSON.stringify(expectedDisabled)) return simWorldFailure(`disabled repair was not RED: ${JSON.stringify(disabled)}`);
    if (JSON.stringify(enabled) !== JSON.stringify(expectedEnabled)) return simWorldFailure(`enabled repair was not GREEN: ${JSON.stringify(enabled)}`);
    if (calls.length !== 2 || calls.some(call => call !== '636ff8ec · root 250d33e7|2c5f98ad')) return simWorldFailure('repair did not receive canonical lineage facts through the real door');
    ctx.recorder.event('main-lineage-landing', { filed: 1, disabled: disabled.status, enabled: enabled.status, blockedWhenDisabled: disabled.blocked, repairedWhenEnabled: enabled.repaired });

    // Independent literal check for the delivered intake contract: replay is idempotent.
    const replay = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-24T00:00:00Z'), port);
    if (replay.read !== 0 || filed.length !== 1) return simWorldFailure('intake replay was not idempotent');
    return { ok: true };
  },
}];
