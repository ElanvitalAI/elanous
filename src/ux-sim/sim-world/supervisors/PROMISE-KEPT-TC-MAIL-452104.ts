import { resolve } from 'node:path';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { intakeOrganMail, prescriptionsPath, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const body = '[COS (OP 비서실장) → TC] GUARDIAN mail#452077: mail:452077 · relay host-revive 후 미응답 및 spot-fleet 실패 실행 집계 #48157의 원인·권한 내 복구안과 현재 상태 확인 요청. 본문은 16건 중 12건만 표시됨. 접근 정책·예산 변경은 OP 판단으로 남기고 LLM 자격 인증은 GUARDIAN 담당.';
const guidance = [
  'only 12 are visible',
  'four unavailable items as unknown, not successful or failed',
  'six source_tree_fresh failures',
  'does not establish the current fleet state or the cause',
  'remeasure the original host probe and relay path',
  'verify recovery before claiming success',
  'Access-policy and budget changes require OP decisions',
  'LLM credential authentication belongs to GUARDIAN',
  'unresolved blockers',
  'missing evidence or permissions',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-TC-MAIL-452104',
  title: 'Prove TC-MAIL-452104 processes the COS incident request through intakeOrganMail',
  async run(ctx) {
    const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
    if (!organ) return simWorldFailure('TC organ unavailable');

    let unknownUnread = true;
    let unknownFiled = '';
    const unknownPort: OrganMailPort = {
      unread: () => unknownUnread ? [{ id: 452104, from: 'COS', kind: 'request', intent: 'request', originKind: 'human', body }] : [],
      reply: () => {},
      ack: () => { unknownUnread = false; },
      fileGoal: (cell) => { unknownFiled = cell; return cell; },
    };
    const unknown = intakeOrganMail(organ, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-23T12:00:00Z'), unknownPort, undefined, undefined, () => new Set());
    const unknownRow = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(row => row.id === 'tc:mail#452104');
    if (unknown.read !== 1 || unknownFiled || !unknownUnread || unknownRow?.status !== 'open' || unknownRow.actor !== 'DSP' || unknownRow.door !== 'fleet-goal') {
      return simWorldFailure(`unknown evidence was not retained: ${JSON.stringify({ unknown, unknownFiled, unknownUnread, unknownRow })}`);
    }
    if (!unknownRow.why?.includes('Human request remains with its owner') || !unknownRow.why?.includes('four unavailable items as unknown')) {
      return simWorldFailure(`unknown incident did not remain open with evidence guidance: ${JSON.stringify(unknownRow)}`);
    }

    let knownUnread = true;
    let knownFiled = '';
    let knownGoal = '';
    const knownPort: OrganMailPort = {
      unread: () => knownUnread ? [{ id: 452104, from: 'COS', kind: 'request', intent: 'request', refs: ['incident:supply-hole:SOLAR-OPTIMIZE'], body }] : [],
      reply: () => {},
      ack: () => { knownUnread = false; },
      fileGoal: (cell, _title, _owner, _mail, goalBody) => { knownFiled = cell; knownGoal = goalBody; return cell; },
    };
    const knownRoot = resolve(ctx.universeRoot, 'known-cause');
    const known = intakeOrganMail(organ, 'tc-super-agent', knownRoot, new Date('2026-12-23T12:00:00Z'), knownPort, undefined, undefined, () => new Set());
    if (known.read !== 1 || knownFiled !== 'TC-CAUSE-SOLAR-OPTIMIZE-1' || !knownGoal) {
      return simWorldFailure(`known incident was not filed through the shipped entry: ${JSON.stringify({ known, knownFiled })}`);
    }
    for (const phrase of guidance) {
      if (!knownGoal.includes(phrase)) return simWorldFailure(`guidance lost: ${phrase}`);
    }
    const repeat = intakeOrganMail(organ, 'tc-super-agent', knownRoot, new Date('2026-12-23T12:01:00Z'), knownPort, undefined, undefined, () => new Set());
    if (repeat.read !== 0 || knownFiled !== 'TC-CAUSE-SOLAR-OPTIMIZE-1') return simWorldFailure('the same incident was processed twice');

    ctx.recorder.event('tc.mail.452104.processed', {
      unknown: { status: unknownRow.status, door: unknownRow.door },
      known: { cell: knownFiled, guidance: guidance.length },
      seed: ctx.seed,
      engine: ctx.engine,
    });
    return { ok: true };
  },
}];
