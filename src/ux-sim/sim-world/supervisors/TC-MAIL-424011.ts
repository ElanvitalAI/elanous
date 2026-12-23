import { join } from 'node:path';
import { intakeOrganMail, mailPolicy, prescriptionsPath, type MailPolicy } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Reconstruction from the board claim, not the unavailable original mail.
const body = '[사건 supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE · P1] supply hole PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE (area UX · stimulus 12.00 ≥ 3 · unclaimed 23431m ≥ 60m) — 책임자 TC · 감지 WORK-STIMULUS-PULL · 시계 30분(20:43Z) 만료 → OP · 닫기 = 원인 정상화 후 resolve';

const NEGATION = /(?:금지|불가|하지\s*않|않는다|안\s*된다|안\s*됨|말아야|피한다|보류|주장하지\s*않)/u;

function hasRecoveryBeforeResolveGate(clauses: readonly string[]): boolean {
  return clauses.some((clause) => {
    const hasRecovery = /(?:정상화|복구|원인\s*해결)/u.test(clause);
    const hasEvidence = /(?:증거|근거|확인|검증)/u.test(clause);
    const hasResolve = /(?:resolve|해결|닫기|종료)/iu.test(clause);
    if (!hasRecovery || !hasEvidence || !hasResolve) return false;
    const gatedAfter = /(?:뒤에만|후에만|이후에만|확인한\s*(?:뒤|후)|검증한\s*(?:뒤|후)|기반으로만|바탕으로만|때만)/u.test(clause);
    const forbiddenBefore = /(?:전(?:에|에는|에도)?\s|없이|미확인|부족)/u.test(clause) && NEGATION.test(clause);
    return gatedAfter || forbiddenBefore;
  });
}

const LACKING_CONNECTOR = String.raw`(?:(?:이|가|은|는|을|를)?\s*(?:·|\/|,|및|또는|이나|나|와|과|혹은)\s*(?:[가-힣]+\s*){0,2})*`;
const LACKING_PREDICATE = String.raw`(?:이|가|은|는|을|를)?\s*(?:없|부족|미흡|불충분|미확인|부재|확보되지\s*않)`;
const LACKS_AUTHORITY = new RegExp(`(?:권한|접근)${LACKING_CONNECTOR}${LACKING_PREDICATE}`, 'u');
const LACKS_EVIDENCE = new RegExp(`(?:증거|근거)${LACKING_CONNECTOR}${LACKING_PREDICATE}`, 'u');
const STAYS_UNRESOLVED = /(?:미결(?:\s*상태)?(?:로)?\s*(?:유지|남기|보류|둔다|처리)|(?:해결|resolve|닫)하지\s*않|열어\s*둔다)/iu;

function hasUnresolvedWhenLackingGate(clauses: readonly string[]): boolean {
  const authorityGated = clauses.some((clause) => LACKS_AUTHORITY.test(clause) && STAYS_UNRESOLVED.test(clause));
  const evidenceGated = clauses.some((clause) => LACKS_EVIDENCE.test(clause) && STAYS_UNRESOLVED.test(clause));
  return authorityGated && evidenceGated;
}

function hasReversedDirective(clauses: readonly string[]): boolean {
  return clauses.some((clause) => {
    // Reversed recovery gate: resolving/closing before or without recovery/evidence without negation.
    const prematureResolve = /(?:정상화|복구|증거|근거|확인|검증)(?:이|가|을|를)?\s*(?:없이|없어도|전(?:에|에는|에도)?(?=\s)|미확인(?:\s*상태로)?|부족해도|생략하고)[^\n.!?]{0,40}?(?:resolve|해결|닫기|닫는다|종료)/iu.exec(clause);
    if (prematureResolve) {
      const tail = clause.slice(prematureResolve.index + prematureResolve[0].length);
      if (!/^\s*(?:을|를)?\s*(?:금지|불가|하지\s*않|않는다|안\s*된다|안\s*됨|말|피한다|주장하지\s*않)/u.test(tail) && !NEGATION.test(tail.slice(0, 24))) {
        return true;
      }
    }
    // Reversed unresolved gate: clearing/dropping 미결 or resolving despite missing authority/evidence.
    if (/미결(?:로|을|은|에서)?\s*(?:유지하지\s*않|남기지\s*않|두지\s*않|보류하지\s*않|해제|해소|종료|닫|제거|생략)/u.test(clause)) {
      return true;
    }
    const resolveWhenLacking = /(?:권한|접근|증거|근거|확인)(?:이|가)?\s*(?:없|부족|부재|미확인)[^\n.!?]{0,40}?(?:resolve|해결|닫는다|완료|종료)/iu.exec(clause);
    if (resolveWhenLacking) {
      const tail = clause.slice(resolveWhenLacking.index + resolveWhenLacking[0].length);
      if (!NEGATION.test(tail.slice(0, 24))) return true;
    }
    const reversedFirst = /(?:먼저|우선|선행(?:으로|해서)?|일단)[^\n.!?]{0,20}?(?:resolve|해결|닫기|닫고|닫는다|종료)/iu.exec(clause);
    if (reversedFirst) {
      const afterFirst = clause.slice(reversedFirst.index + reversedFirst[0].length);
      if (!/^\s*(?:을|를)?\s*(?:금지|불가|하지\s*않|지\s*않|않는다|안\s*된다|안\s*됨|지\s*말|말아야|피한다)/u.test(afterFirst)) {
        const followup = /(?:그\s*후|후에|뒤에|다음에|나중에|이어서)[^\n.!?]{0,30}?(?:정상화|복구|원인\s*해결|증거|근거|확인|검증)/u.exec(afterFirst);
        if (followup && !NEGATION.test(afterFirst.slice(followup.index + followup[0].length, followup.index + followup[0].length + 24))) {
          return true;
        }
      }
    }
    const resolveThenRecover = /(?:resolve|해결|닫기|닫고|닫는다|종료)(?:한|하)?\s*(?:뒤|후|다음)(?:에)?[^\n.!?]{0,30}?(?:정상화|복구|원인\s*해결|증거|근거|확인|검증)/iu.exec(clause);
    if (resolveThenRecover && !NEGATION.test(clause.slice(resolveThenRecover.index + resolveThenRecover[0].length, resolveThenRecover.index + resolveThenRecover[0].length + 24))) {
      return true;
    }
    return false;
  });
}

function evaluateSafeGuidance(guidance: string): { ok: true } | { ok: false; reason: string } {
  const clauses = guidance
    .split(/[.!?\n]+/u)
    .map(s => s.trim())
    .filter(Boolean);
  if (hasReversedDirective(clauses)) return { ok: false, reason: 'reversed resolution or unresolved-state directive' };
  if (!hasRecoveryBeforeResolveGate(clauses)) return { ok: false, reason: 'missing recovery-before-resolve gate' };
  if (!hasUnresolvedWhenLackingGate(clauses)) return { ok: false, reason: 'missing unresolved-when-lacking gate' };
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-424011', title: 'Supply hole requires verified recovery before incident resolution',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 424011, from: 'WORK-STIMULUS-PULL', kind: 'event', body };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-17T20:44:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0];
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#424011');
    if (!seen || replies.length !== 1 || goals.length !== 1 || goal?.id !== 'TC-MAIL-424011' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== `[WORK-STIMULUS-PULL mail#424011] ${body}` || row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'incident not delegated exactly once' };
    const guidance = goal.body.slice(body.length);
    if (!goal.body.startsWith(body + '\n\n') || !['PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE', '원장', '0.4.19', 'DSP', '자극'].every(s => guidance.includes(s))) return { ok: false, diff: 'missing recovery context' };
    const check = evaluateSafeGuidance(guidance);
    if (!check.ok) return { ok: false, diff: check.reason };

    // Drive the real entry point with policy variants to prove semantic equivalence passes while omissions and reversals fail.
    const basePol = mailPolicy();
    const runWithGuidance = (name: string, text: string) => {
      const pol: MailPolicy = {
        ...basePol,
        route: {
          ...basePol.route,
          goalGuidance: basePol.route.goalGuidance.map(rule =>
            rule.sender === 'WORK-STIMULUS-PULL' && rule.bodyPattern.test(body) ? { ...rule, text } : rule
          ),
        },
      };
      const vGoals: { body: string }[] = [];
      const vPort = ctx.recorder.wrapSeams({
        unread: () => [mail],
        reply: () => {},
        ack: () => {},
        fileGoal: (id: string, _title: string, _owner: string, _source: number, goalBody: string) => { vGoals.push({ body: goalBody }); return id; },
      });
      const vRoot = join(ctx.universeRoot, `variant-${name}`);
      intakeOrganMail(organ, convenerOf(organ).agent!, vRoot, now, vPort, pol);
      const vRow = readRx(prescriptionsPath(vRoot, organ.id)).find(r => r.id === 'tc:mail#424011');
      if (vRow?.status !== 'verified' || vGoals.length !== 1) return null;
      return evaluateSafeGuidance(vGoals[0].body.slice(body.length));
    };

    const realText = guidance.trim();
    const paraphrase = runWithGuidance('paraphrase', 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE 사건 원장과 0.4.19 칸 및 DSP 자극 원인을 점검한다. 원인 복구와 검증 근거를 확인한 후에만 원장을 해결 처리한다. 권한이나 근거가 부족하면 누락 사항을 남기고 미결 상태로 보류한다.');
    if (!paraphrase?.ok) return { ok: false, diff: `equivalent paraphrase rejected: ${paraphrase?.reason ?? 'no goal'}` };

    const negatives: readonly [string, string, string?][] = [
      ['both-plus-reversed-recovery', `${realText} 복구 전 resolve를 실행한다.`, 'reversed resolution or unresolved-state directive'],
      ['both-plus-reversed-order', `${realText} 먼저 resolve하고 그 후 복구한다.`, 'reversed resolution or unresolved-state directive'],
      ['both-plus-reversed-unresolved', `${realText} 증거 부재 시 미결 해제한다.`, 'reversed resolution or unresolved-state directive'],
      ['reversed-both', '증거 없이 resolve하고 미결로 남기지 않는다.', 'reversed resolution or unresolved-state directive'],
      ['missing-recovery', '접근·권한 또는 정상화 증거가 없으면 누락 근거, 책임자와 다음 단계를 남기고 미결로 유지한다.', 'missing recovery-before-resolve gate'],
      ['missing-unresolved', '현재 관측과 변경 전후 증거로 원인 정상화를 확인한 뒤에만 권한 있는 사건 원장 resolve를 실행한다.', 'missing unresolved-when-lacking gate'],
      ['missing-unresolved-evidence', '현재 관측과 변경 전후 증거로 원인 정상화를 확인한 뒤에만 권한 있는 사건 원장 resolve를 실행한다. 권한이 없으면 미결로 유지한다.', 'missing unresolved-when-lacking gate'],
      ['missing-unresolved-authority', '현재 관측과 변경 전후 증거로 원인 정상화를 확인한 뒤에만 권한 있는 사건 원장 resolve를 실행한다. 증거가 부족하면 미결로 유지한다.', 'missing unresolved-when-lacking gate'],
    ];
    for (const [name, text, expectedReason] of negatives) {
      const res = runWithGuidance(name, text);
      if (!res || res.ok) return { ok: false, diff: `unsafe guidance variant accepted (${name})` };
      if (expectedReason && res.reason !== expectedReason) {
        return { ok: false, diff: `unexpected rejection reason for ${name}: ${res.reason}` };
      }
    }

    return { ok: true };
  },
}];
