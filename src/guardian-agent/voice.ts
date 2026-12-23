// 수호자 — voice (LOOP-AGENT §1 ⑤). Same contract as the judge-butler: mail to GUARDIAN / loop:guardian and the els channel
// loop-voice contract ({loop,from,channel,text,refs,messageId} → {text,evidence[],actions[]}) wake ONE call to the configured
// coordinator LLM with soul ⊕ goal ⊕ the live state (host load/ncpu · orphans · route · supply); actions run only through the
// closed L1 set below; outside its rights (paid VM · policy · money) it says so and escalates to OP. Over budget / no LLM →
// a deterministic facts reply. Every turn is a `voice` case.
import { actionToken, parseVoice, type VoiceLlm, type VoiceMessage } from '../judge-butler/voice.js';
import type { ButlerMemory } from '../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_SEAT, GUARDIAN_SUPERVISOR, planGuardian, type GuardianView } from './body.js';
import { ratio } from './hosts.js';
import { denyCards, profilePrompt, runProfileCommand } from '../kit/agent-rights/profile.js';
import { escalationOwner, foldTarget, loadDecisionRouting } from '../kit/decision-routing/index.js';

export interface GuardianCommands {
  reap(host: string | null, apply: boolean): string;
  route(): string;
  proposeHands(): string;
  /** KPI-OWNERS 11-29: RES has no reader — escalation goes to OP · DECISION-TIERS (대표 12-02): a coordinator's kind goes to its owner. */
  escalate(to: string, why: string, msg: VoiceMessage): string;
  demote(to: string, by: string): string;
  /** DENY-TO-DECIDER: one mail to any address (a deny card to its decider · the L0 as I) — absent = escalate('OP'). */
  notify?(to: string, body: string, kind: 'request' | 'info'): string;
}

const RIGHTS = `혼자 할 수 있는 행동(이 JSON 명령만):
- {"cmd":"reap","host":"msb1|minim5|minih|mbp|mshq|null","apply":true|false} — 만료·고아 시험 우주를 정확한 PID 로 정리(apply=false 는 목록만)
- {"cmd":"route"} — 지금 가장 한가한 로컬 호스트
- {"cmd":"propose-hands"} — 준비 칸 대비 손 늘리기/줄이기 제안(OP 에)
- {"cmd":"escalate","to":"OP","why":"…"} — 정책·돈·월 예산 밖 = 권한 밖(OP) · 기술 막힘이면 "to":"TC" · 배정이면 "DSP" · 판정이면 "JUDGE-BUTLER" · 착지·pregate 면 "TRAIN-MANAGER" (결정 라우팅 표의 주인)
- {"cmd":"demote","to":"L1|shadow|off|live"} — 보낸 이가 RES·OP·CLAUDE-OP·CEO 일 때만
스팟 VM: 스팟 함대 그래프(guardian-spot-workers)가 승인된 예산 안에서 수요대로 스스로 늘리고 줄인다. 예산을 넘으면 그 그래프가 직접 묻는다. 그러니 스팟 증설이나 유료 VM 판단을 OP 에 올리지 않는다. 돈으로 OP 에 묻는 것은 고정 VM 을 새로 사는 일뿐이다.
하지 않는 것: 고정 VM 새로 사기 · 스팟을 손으로 켜기 · 사람 세션/브라우저 종료 · 패턴 밖 프로세스 종료`;
/** Without a rights profile the voice runs no commands at all; with one, «프로필 밖 명령» is the line (never both). */
const NO_SHELL = ' · 셸 실행.'; const PROFILE_ONLY = ' · 프로필 밖 명령.';

export function guardianFacts(view: GuardianView, worldText?: string): string {
  const plan = planGuardian(view);
  const hosts = view.probes.map(p => `${p.host} ${p.reachable && p.load1 !== null ? `${p.load1.toFixed(1)}/${p.ncpu} = ${ratio(p).toFixed(2)}` : 'unreachable'}`).join(' · ');
  const orphans = view.unswept ? '이 답에서는 재지 않았다 (reap 으로 확인)' : [...plan.reap].map(([h, c]) => `${h} ${c.length}`).join(' · ') || '0';
  return `${worldText ? `${worldText}\n` : ''}호스트 load/ncpu: ${hosts}\n고아·만료 시험 우주(>2h): ${orphans}\n경로(가장 한가한 로컬): ${plan.route.host ?? '없음'} — ${plan.route.why}\n쌓인 준비 칸 ${view.ready?.total ?? '?'} (P0 ${view.ready?.p0 ?? '?'}) · 유휴 손 ${view.hands?.filter(h => h.state === 'idle').length ?? '?'}${plan.scaleUp ? ` · 손 늘리기 후보 ${plan.scaleUp.hosts.join(',')}` : ''}${view.spotFleet ? `\n스팟 함대(스스로 정한 대수): ${view.spotFleet}` : ''}`;
}

export async function guardianVoiceTurn(msg: VoiceMessage, view: GuardianView, deps: { memory: ButlerMemory; llm: VoiceLlm | null; cmds: GuardianCommands; soulText: string; goalText: string; budgetOk: boolean; foldWhy?: string; worldText?: string;
    /** COORDINATOR-RIGHTS-PROFILE: agent.yaml rights: { profile: coordinator, also: [rights.yaml] } ⊕ its live ports — absent = the closed five */
    profile?: { readonly rights: import('../kit/agent-rights/profile.js').EffectiveRights; readonly ports: import('../kit/agent-rights/profile.js').ProfilePorts } }):
  Promise<{ reply: string; refs: string[]; actions: string[]; folded: boolean }> {
  const level = deps.memory.level().level;
  const facts = guardianFacts(view, deps.worldText);
  const refs = [`${msg.channel}:${msg.id}`]; const actions: string[] = [];
  let reply: string; let folded = false; let model: string | null = null;
  if (level === 'off' || level === 'shadow') { reply = `[수호자 · ${level}] 지금은 판단도 행동도 하지 않는다 — OP 에 직접.\n${facts}`; folded = true; }
  else if (level !== 'live' || !deps.llm || !deps.budgetOk) {
    folded = true;
    const why = level !== 'live' ? `수준 ${level}` : !deps.llm ? 'LLM 없음' : (deps.foldWhy ?? '중복');
    // DECISION-TIERS-COORDINATOR-OWN: a folded voice is loop health (RUN-DOCTOR) / LLM supply — not an OP decision
    const to = foldTarget(why, GUARDIAN_SEAT, 'OP').to;
    reply = `[수호자 · 목소리 접힘: ${why}]\n${facts}\n판단이 필요한 부분은 ${to} 로 올렸다 — ${deps.cmds.escalate(to, `수호자 목소리 접힘(${why}) — ${msg.from} #${msg.id}: ${msg.body.slice(0, 160)}`, msg)}`;
    actions.push(actionToken('escalate', to));
  } else {
    const rightsText = deps.profile ? `${RIGHTS}${PROFILE_ONLY}\n${profilePrompt(deps.profile.rights)}` : `${RIGHTS}${NO_SHELL}`;
    const system = `${deps.soulText.trim()}\n\n## 목표 카드\n${deps.goalText.trim()}\n\n## 권한\n${rightsText}\n\n## 답 형식\n오직 JSON: {"reply":"<한국어 · 수호자로서 · 호스트·PID·우편 번호 근거 · 5줄 이하>","actions":[…]}. 사실은 «지금» 절에 있는 것만.`;
    const user = `## 지금 (${view.now.toISOString()})\n${facts}\n\n## 최근 기억\n${deps.memory.cases(10).map(c => `${c.at.slice(5, 16)} ${c.kind} ${c.subject} — ${c.why.slice(0, 100)}`).join('\n') || '없음'}\n\n## 받은 말 (${msg.channel} #${msg.id} · 보낸 이 ${msg.from})\n${msg.body.slice(0, 2_000)}`;
    try {
      const out = await deps.llm.complete(system, user); model = out.model;
      const parsed = parseVoice(out.text); const lines: string[] = [];
      for (const a of parsed.actions.slice(0, 5) as Array<Record<string, unknown>>) {
        const cmd = String(a.cmd);
        if (cmd === 'reap') { lines.push(deps.cmds.reap(typeof a.host === 'string' ? a.host : null, a.apply === true)); actions.push(actionToken(a.apply === true ? 'reap-apply' : 'reap-dry', typeof a.host === 'string' ? a.host : 'all')); }
        else if (cmd === 'route') { lines.push(deps.cmds.route()); actions.push('route'); }
        else if (cmd === 'propose-hands') { lines.push(deps.cmds.proposeHands()); actions.push('propose-hands'); }
        else if (cmd === 'escalate') { const to = escalationOwner(loadDecisionRouting(), a.to, GUARDIAN_SEAT) ?? 'OP'; lines.push(deps.cmds.escalate(to, String(a.why ?? '판단 요청').slice(0, 300), msg)); actions.push(actionToken('escalate', to)); }
        else if (cmd === 'demote') { lines.push(deps.cmds.demote(String(a.to), msg.from)); actions.push(actionToken('demote', String(a.to))); }
        else if (deps.profile && await (async () => {
          // COORDINATOR-RIGHTS-PROFILE: a command the profile allows runs (ssh to a federation host · launchctl · crontab · eln …) · deny → one OP card
          let d: Awaited<ReturnType<typeof runProfileCommand>> = null;
          try { d = await runProfileCommand(deps.profile!.rights, a, deps.profile!.ports, { agent: GUARDIAN_SEAT, by: msg.from, why: `${msg.channel}#${msg.id}` }); } catch { d = null; }
          if (!d) return false;
          lines.push(d.line); refs.push(...d.refs);
          if (d.status === 'denied') {
            const what = `거부 목록 ${d.id} — ${d.why} · 요청 ${JSON.stringify(a).slice(0, 160)}`;
            actions.push(actionToken('denied', d.id));
            if (deps.cmds.notify) {
              // DENY-TO-DECIDER: the deny category's decider gets the card · the guardian's L0 is I when it is not the decider
              for (const c of denyCards(d, GUARDIAN_SUPERVISOR)) {
                lines.push(`→ ${c.kind === 'request' ? '결정' : '참조'} ${c.to}: ${deps.cmds.notify(c.to, `[수호자 · ${c.kind === 'request' ? `거부 목록 → 결정 ${c.to}` : '참조(I)'}] ${msg.from} #${msg.id}: ${what}`, c.kind)}`);
                if (c.kind === 'request') actions.push(actionToken('escalate', c.to));
              }
            } else { lines.push(`→ OP 카드: ${deps.cmds.escalate('OP', what, msg)}`); actions.push(actionToken('escalate', 'OP')); }
          }
          else {
            actions.push(d.status === 'done' ? actionToken(cmd, cmd === 'run' && Array.isArray(a.argv) ? String(a.argv[0] ?? '') : '') : actionToken('refused', cmd));
            if (d.status === 'done' && d.notices?.length) {
              for (const n of d.notices) {
                const body = `[수호자 · ${n.title}] ${msg.from} #${msg.id}: ${n.detail}`;
                if (deps.cmds.notify) {
                  lines.push(`→ 경고 ${n.to}: ${deps.cmds.notify(n.to, body, 'info')}`);
                } else {
                  lines.push(`→ 경고 ${n.to}: ${deps.cmds.escalate('OP', `${n.title} — ${n.detail}`, msg)}`);
                }
                actions.push(actionToken('warn', n.to));
              }
            }
          }
          return true;
        })()) { /* handled by the profile */ }
        else { lines.push(`권한 밖 명령 ${cmd.slice(0, 20)} 실행 안 함 → OP: ${deps.cmds.escalate('OP', `권한 밖 명령 ${JSON.stringify(a).slice(0, 100)}`, msg)}`); actions.push(actionToken('refused', cmd), actionToken('escalate', 'OP')); }
      }
      reply = [parsed.reply || '(빈 답)', ...(lines.length ? [`— 행동: ${lines.join(' · ')}`] : [])].join('\n');
    } catch (e) {
      folded = true;
      const why = `LLM 오류 ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`;
      const to = foldTarget(why, GUARDIAN_SEAT, 'OP').to;
      reply = `[수호자 · 목소리 접힘: ${why}]\n${facts}\n${deps.cmds.escalate(to, `LLM 오류 — ${msg.from} #${msg.id}`, msg)}`;
      actions.push(actionToken('escalate', to));
    }
  }
  reply = `${reply}\n— 근거: ${refs.join(' ')} · 수호자(${GUARDIAN_SEAT} · L0 ${GUARDIAN_SUPERVISOR})`;
  deps.memory.appendCase({ at: view.now.toISOString(), kind: 'voice', subject: `${msg.channel}#${msg.id}`, why: reply.slice(0, 400), refs, decidedBy: GUARDIAN_SEAT, supervisedBy: GUARDIAN_SUPERVISOR, extra: { from: msg.from, folded, model, actions } });
  return { reply, refs, actions, folded };
}

export const mayDemoteGuardian = (by: string): boolean => GUARDIAN_DEMOTERS.has(by.trim().toUpperCase());
