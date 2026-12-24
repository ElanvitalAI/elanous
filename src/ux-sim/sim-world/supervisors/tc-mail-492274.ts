import { join } from 'node:path';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { contractUnregisteredScenes } from '../../../kit/requirement-judge/contract-evidence.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldScenarios as proofScenes } from './goal-pr-birth-pregate-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-492274', title: 'Process the PR birth pregate missing-scene request',
  async run(ctx) {
    const organ = loadOrgans().find(row => row.spec?.id === 'tc')?.spec;
    if (!organ) return simWorldFailure('TC organ missing');
    const body = '[판정 집사 · 필수 반송] PR-BIRTH-PREGATE: 필수 1 반송: Complete core — missing C1 sim supervisors/GOAL-PR-BIRTH-PREGATE-PROOF · C2 sim supervisors/GOAL-PR-BIRTH-PREGATE-PROOF — 계약 장면 미등록 supervisors/GOAL-PR-BIRTH-PREGATE-PROOF (착지 PR 이 장면을 쓰지 않음 → 장면 공급). 서명하지 않음 — 채우면 다음 틱에 다시 판정.';
    const mail = { id: 492274, from: 'REVIEW-LOOP', kind: 'request', body };
    let acked = false;
    const filed: Array<{ cell: string; body: string; claim: string }> = [];
    const port = {
      unread: () => acked ? [] : [mail], reply: () => {}, ack: () => { acked = true; },
      fileGoal: (cell: string, _title: string, _owner: string, _mail: number | string, original: string, claim: string) => {
        filed.push({ cell, body: original, claim }); return cell;
      },
    };
    const root = join(ctx.universeRoot, 'mail');
    const now = new Date('2026-12-24T00:00:00Z');
    intakeOrganMail(organ, 'tc-super-agent', root, now, port);
    intakeOrganMail(organ, 'tc-super-agent', root, now, port);
    const rows = readRx(prescriptionsPath(root, 'tc'));
    if (!acked || filed.length !== 1 || filed[0]?.cell !== 'TC-MAIL-492274' || filed[0]?.body !== body || filed[0]?.claim !== `[REVIEW-LOOP mail#492274] ${body}` ||
        !rows.some(row => row.id === 'tc:mail#492274' && row.status === 'verified')) return simWorldFailure(`mail intake: ${JSON.stringify({ filed, acked, rows })}`);
    const proof = { kind: 'sim', status: 'new', ref: 'supervisors/GOAL-PR-BIRTH-PREGATE-PROOF' } as const;
    const contract: GoalContract = { contract: 'goal-contract@1', goal: 'PR-BIRTH-PREGATE', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'PR birth', security4: 'none', proof }, { id: 'C2', claim: 'No-receipt supply', security4: 'none', proof }],
      edges: [], universe: [] };
    const missing = contractUnregisteredScenes(contract, () => new Set());
    if (JSON.stringify(missing) !== '["supervisors/GOAL-PR-BIRTH-PREGATE-PROOF"]') return simWorldFailure(`missing scene not detected: ${JSON.stringify(missing)}`);
    const present = contractUnregisteredScenes(contract);
    if (present.length !== 0) return simWorldFailure(`scene still unregistered: ${JSON.stringify(present)}`);
    const scenario = proofScenes.find(row => row.id === 'GOAL-PR-BIRTH-PREGATE-PROOF');
    if (!scenario) return simWorldFailure('registered proof module does not export the named scenario');
    const result = await scenario.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'birth-proof') });
    if (!result.ok) return result;
    ctx.recorder.event('mail-proof', { filed: filed[0]!.cell, missingBefore: missing, missingAfter: present });
    return { ok: true };
  },
}];
