import { join } from 'node:path';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { contractUnregisteredScenes } from '../../../kit/requirement-judge/contract-evidence.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldScenarios as proofScenes } from './goal-pr-birth-pregate-proof.js';
import { simWorldScenarios as trainScenes } from './tc-mail-483281.js';
import { simWorldScenarios as incidentScenes } from './tc-mail-452104.js';
import { simWorldScenarios as supplyScenes } from './TC-MAIL-424015.js';
import { simWorldScenarios as causeScenes } from './mail-cell-by-cause.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-492274', title: 'Process the PR birth pregate missing-scene request',
  async run(ctx) {
    const organ = loadOrgans().find(row => row.spec?.id === 'tc')?.spec;
    if (!organ) return simWorldFailure('TC organ missing');
    const body = '[판정 집사 · 필수 반송] PR-BIRTH-PREGATE: 필수 1 반송: Complete core — missing C1 sim supervisors/GOAL-PR-BIRTH-PREGATE-PROOF · C2 sim supervisors/GOAL-PR-BIRTH-PREGATE-PROOF — 계약 장면 미등록 supervisors/GOAL-PR-BIRTH-PREGATE-PROOF (착지 PR 이 장면을 쓰지 않음 → 장면 공급). 서명하지 않음 — 채우면 다음 틱에 다시 판정.';
    const mail = { id: 492274, from: 'REVIEW-LOOP', kind: 'request', body };
    let acked = false; const replies: Array<{ to: string; from: string; text: string; id: number }> = [];
    const filed: Array<{ cell: string; body: string; claim: string }> = [];
    const port = {
      unread: () => acked ? [] : [mail], reply: (to: string, from: string, text: string, id: number) => { replies.push({ to, from, text, id }); }, ack: () => { acked = true; },
      fileGoal: (cell: string, _title: string, _owner: string, _mail: number | string, original: string, claim: string) => {
        filed.push({ cell, body: original, claim }); return cell;
      },
    };
    const root = join(ctx.universeRoot, 'mail');
    const now = new Date('2026-12-24T00:00:00Z');
    intakeOrganMail(organ, 'tc-super-agent', root, now, port);
    intakeOrganMail(organ, 'tc-super-agent', root, now, port);
    const rows = readRx(prescriptionsPath(root, 'tc'));
    const mailRows = rows.filter(row => row.id === 'tc:mail#492274');
    if (acked || filed.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known')) return simWorldFailure(`mail intake: ${JSON.stringify({ filed, acked, replies, rows })}`);
    if (replies.length !== 1 || replies[0]?.to !== 'REVIEW-LOOP' || replies[0]?.from !== 'TC' || replies[0]?.id !== 492274 || !replies[0]?.text.includes('행동 없음') || !replies[0]?.text.includes('까닭을 모르는 우편이라 칸을 만들지 않았고 주인이 읽습니다') || !replies[0]?.text.includes('tc:mail#492274')) return simWorldFailure(`incorrect no-action receipt: ${JSON.stringify(replies)}`);
    if (mailRows[0]?.actor !== 'DSP' || mailRows[0]?.door !== 'fleet-goal' || mailRows[0]?.symptom !== `mail #492274 from REVIEW-LOOP: ${body.slice(0, 160)}`) return simWorldFailure(`original mail routing evidence lost: ${JSON.stringify(mailRows)}`);
    // The same complete letter with a recognized incident still delegates exactly once.
    // Unknown causes above must never be promoted merely to recover the old assertion.
    const recognizedMail = { ...mail, refs: ['incident:landing-audit-door:pregate-head:review-must-open'] };
    let recognizedAcked = false;
    const recognizedGoals: Array<{ cell: string; owner: string; source: number | string; body: string; claim: string }> = [];
    const recognizedPort = {
      unread: () => recognizedAcked ? [] : [recognizedMail],
      reply: () => {},
      ack: () => { recognizedAcked = true; },
      fileGoal: (cell: string, _title: string, owner: string, source: number | string, goalBody: string, claim: string) => {
        recognizedGoals.push({ cell, owner, source, body: goalBody, claim }); return cell;
      },
    };
    const recognizedRoot = join(ctx.universeRoot, 'recognized-mail');
    intakeOrganMail(organ, 'tc-super-agent', recognizedRoot, now, recognizedPort);
    intakeOrganMail(organ, 'tc-super-agent', recognizedRoot, now, recognizedPort);
    const recognizedRows = readRx(prescriptionsPath(recognizedRoot, 'tc')).filter(row => row.id === 'tc:mail#492274');
    const goal = recognizedGoals[0];
    const expectedClaim = 'Six hours of landing audits (at least five) record no review-must-open failure at the pregate receipt request door: `' + `bun -e 'import {readAudits} from "./src/kit/landing-audit/live.ts"; import {effectiveInstanceRoot} from "./src/instance/resolve.ts"; const a=readAudits(effectiveInstanceRoot()).filter(r=>Date.parse(r.at)>Date.now()-216e5); if(a.length<5) throw Error("landing audit not measured for the six hours"); console.log(a.flatMap(r=>r.doors ?? []).filter(d=>d.act==="pregate-head" && d.cause==="review-must-open").length)'` + '` reports 0';
    if (!recognizedAcked || recognizedGoals.length !== 1 || goal?.cell !== 'TC-CAUSE-LANDING-PREGATE-REVIEW-1' || goal.owner !== 'TC' || goal.source !== 492274 ||
        goal.body !== `${body}\n\nmsg:492274` || goal.claim !== expectedClaim || recognizedRows.length !== 1 || recognizedRows[0]?.status !== 'verified') {
      return simWorldFailure(`recognized mail delegation: ${JSON.stringify({ recognizedAcked, recognizedGoals, recognizedRows, bodyMatches: goal?.body === `${body}\n\nmsg:492274`, claimMatches: goal?.claim === expectedClaim, expectedClaim })}`);
    }
    if (acked || replies.length !== 1 || filed.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known')) return simWorldFailure(`mail intake: ${JSON.stringify({ filed, acked, replies, rows })}`);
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
    for (const [id, scenarios] of [
      ['TC-MAIL-483281', trainScenes],
      ['TC-MAIL-452104', incidentScenes],
      ['TC-MAIL-424015', supplyScenes],
      ['MAIL-CELL-BY-CAUSE', causeScenes],
    ] as const) {
      const scene = scenarios.find(row => row.id === id);
      if (!scene) return simWorldFailure(`missing required scene: ${id}`);
      const check = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, id) });
      if (!check.ok) return simWorldFailure(`${id}: ${check.diff ?? check.reason ?? 'failed'}`);
    }
    ctx.recorder.event('mail-proof', { filed: filed.length, missingBefore: missing, missingAfter: present });
    return { ok: true };
  },
}];
