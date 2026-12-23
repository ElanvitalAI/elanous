import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { tickHasTime } from '../kit/tick-clock/index.js';
import { fileMemory } from '../judge-butler/memory.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../guardian-agent/body.js';

const stateRoot = () => (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
export const guardianMemory = () => fileMemory(stateRoot(), { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });

/** GUARDIAN-V3-SMART: the voice cards from the ONE definition — soul.md ⊕ the agent.yaml soul block · goal ⊕ KPIs ⊕ done-when ⊕
 *  never ⊕ the latest retro (graphs/loop-agents/guardian/agent.yaml · src/guardian-agent/smart.ts guardianVoiceCards). */
export function cards(root: string | null = (() => { try { return stateRoot(); } catch { return null; } })()): { soulText: string; goalText: string; perHour: number } {
  const { guardianPkgDir, guardianDef } = require('../guardian-agent/def.js') as typeof import('../guardian-agent/def.js');
  const { guardianVoiceCards } = require('../guardian-agent/smart.js') as typeof import('../guardian-agent/smart.js');
  let soulMd = ''; try { soulMd = readFileSync(join(guardianPkgDir(), 'soul.md'), 'utf8'); } catch { soulMd = ''; }
  return guardianVoiceCards(guardianDef(root ? { stateRoot: root } : {}), soulMd, root);
}

/** The spot fleet's last decision in its own words, with its time. It launches and stops spots inside the approved budget by itself. */
export function spotFleetLine(seatState = join(homedir(), ...DEFAULT_SEAT_STATE_SEGMENTS)): string | undefined {
  try {
    const d = JSON.parse(readFileSync(join(seatState, 'RES/graph-state/spot-workers/decision.json'), 'utf8')) as { ts?: string; rule?: { why?: string } };
    return d.rule?.why ? `${d.rule.why} · ${d.ts ?? '시각 모름'}` : undefined;
  } catch { return undefined; }
}

type Live = import('../guardian-agent/live.js').GuardianLive;
export async function voiceOnce(given: Live, msg: import('../judge-butler/voice.js').VoiceMessage) {
  const { guardianVoiceTurn } = await import('../guardian-agent/voice.js');
  const { configuredVoiceLlm } = await import('../judge-butler/live.js');
  const { planGuardian } = await import('../guardian-agent/body.js');
  const { killExact } = await import('../guardian-agent/reaper.js');
  const spotFleet = spotFleetLine(), live: Live = { ...given, view: { ...given.view, ...(spotFleet ? { spotFleet } : {}) } };
  const c = cards(); const mem = live.ports.memory;
  const s = mem.readState(); const nowMs = live.view.now.getTime();
  s.voiceTurns = s.voiceTurns.filter(t => nowMs - t < 3_600_000);
  // MAIL-CAPS-IMPORTANCE: no count — only a duplicate (same body in the policy window) or no voice (per_hour 0) folds
  const { noteVoiceSeen } = await import('../kit/mail-importance/index.js');
  const seen = noteVoiceSeen(s.voiceSeen, msg.from, msg.body, null, nowMs); s.voiceSeen = seen.seen;
  const budgetOk = c.perHour > 0 && !seen.duplicate; if (budgetOk) s.voiceTurns.push(nowMs);
  mem.writeState(s);
  const record = (folded: boolean): void => { if (folded || seen.duplicate) return; const s2 = mem.readState(); s2.voiceSeen = [...(s2.voiceSeen ?? []), seen.entry]; mem.writeState(s2); };
  const plan = planGuardian(live.view);
  const { readPulseSnapshot, renderWorld } = await import('../guardian-agent/world.js');
  const { renderKpiTable } = await import('../guardian-agent/subagents.js');
  const snap = readPulseSnapshot(live.stateRoot);
  // COORDINATOR-RIGHTS-PROFILE: graphs/loop-agents/guardian/agent.yaml rights → the shared profile (⊕ rights.yaml deny rows)
  const { agentRightsFor } = await import('../kit/agent-rights/profile.js');
  const profileRights = agentRightsFor(GUARDIAN_ID);
  const profile = profileRights ? { rights: profileRights, ports: (await import('../kit/agent-rights/live.js')).liveProfilePorts(live.stateRoot) } : null;
  const res = await guardianVoiceTurn(msg, live.view, { ...(profile ? { profile } : {}), memory: mem, llm: configuredVoiceLlm(900, 'loop-agent:guardian'), soulText: c.soulText, goalText: c.goalText, budgetOk, foldWhy: c.perHour <= 0 ? '목소리 없음(per_hour 0)' : '중복(같은 내용 1시간 안)', ...(snap ? { worldText: `${renderWorld(snap.world)}\n${renderKpiTable(snap.kpi)}` } : {}), cmds: {
    reap: (host, apply) => {
      const now = live.view.unswept && live.sweep ? { ...live.view, ...live.sweep(host || undefined), unswept: false } : live.view;
      const entries = [...(now === live.view ? plan : planGuardian(now)).reap].filter(([h]) => !host || h === host);
      const unknown = [...now.procs].filter(([h, x]) => x === null && (!host || h === host)).map(([h]) => h);
      const rest = unknown.length ? ` · 못 잰 서버 ${unknown.join(',')} (다음 회차)` : '';
      if (!apply) return `정리 대상 ${entries.map(([h, x]) => `${h} ${x.length}`).join(' · ') || '없음'}${rest}`;
      return (entries.map(([h, x]) => { if (!tickHasTime()) return `${h} 다음 회차`; const r = killExact(h, x); for (const k of r.killed) live.ports.audit({ at: new Date().toISOString(), host: h, pid: k, by: 'GUARDIAN', via: `voice ${msg.channel}#${msg.id}` }); return `${h} 정리 ${r.killed.length}`; }).join(' · ') || '정리할 것 없음') + rest;
    },
    route: () => `경로 ${plan.route.host ?? '없음'} — ${plan.route.why}`,
    proposeHands: () => plan.scaleUp ? `손 늘리기 후보 ${plan.scaleUp.hosts.join(',')} (${plan.scaleUp.why}) — tick 이 RES 에 제안` : plan.paidEscalation ? `로컬에 자리가 없다. 스팟 함대가 예산 안에서 늘린다: ${live.view.spotFleet ?? '마지막 결정을 못 읽음'}` : '지금은 손을 늘릴 근거가 없다',
    notify: (to, body, kind) => { const id = live.ports.post(`guardian-voice-deny:${msg.channel}:${msg.id}:${to}`, to, body, kind); return `→ ${to}${id ? ` #${id}` : ' (이미 올림)'}`; },
    escalate: (to, why) => { const id = live.ports.post(`guardian-voice-esc:${msg.channel}:${msg.id}:${to}`, to, `[수호자 → ${to}] ${msg.from} #${msg.id}: ${why}`, 'request'); return `→ ${to}${id ? ` #${id}` : ''}`; },
    demote: (to, by) => { if (!GUARDIAN_DEMOTERS.has(by.toUpperCase())) return `수준 변경 거절 — ${by}`; try { mem.setLevel(to as never, by, `voice ${msg.channel}#${msg.id}`); return `수준 → ${to}`; } catch (e) { return `수준 변경 실패 — ${e instanceof Error ? e.message : String(e)}`; } },
  } });
  record(res.folded); // the dedupe key counts only once answered (MAIL-CAPS-IMPORTANCE)
  return res;
}

/** LOOP-TAB-PARITY step 2: the guardian's own mail · ✋ · bus through the SAME pass as every loop agent (src/loop-agent/own-inbox-pass.ts) —
 *  one line ⊕ 근거 msg · delivered → seen · questions first · bus decision/commitment · ✋ outcome · backlog fold. `live` = the tick's
 *  view; absent (the pulse) = built on the first voice turn only. off / shadow = no pass (as the old inbox). */
export async function guardianOwnInbox(liveIn?: Live, probes?: () => readonly import('../guardian-agent/hosts.js').HostProbe[]): Promise<import('../loop-agent/own-inbox-pass.js').OwnInboxPassReport | null> {
  if (['off', 'shadow'].includes(guardianMemory().level().level)) return null;
  const { liveOwnInboxPass } = await import('../loop-agent/own-inbox-pass.js');
  let live: Live | null = liveIn ?? null; let built = false;
  // GUARDIAN-CAPACITY-DOOR: «게이트 슬롯 N 늘려» · «머신 현황» are answered here before the voice (LLM 0 · kit/capacity-door ·
  // graphs/policies/guardian-capacity-door.yaml) — lease ⊕ pool admission ⊕ one res-decision receipt, or a refusal with its reason.
  // An unreadable policy or a door that is not this mail's → the voice, as before.
  const door = await (async () => {
    try {
      const { capacityDoor } = await import('../kit/capacity-door/index.js');
      const { liveCapacityDoorPolicy, liveCapacityDoorPorts } = await import('../kit/capacity-door/live.js');
      const policy = liveCapacityDoorPolicy();
      const { readPulseSnapshot, renderWorld } = await import('../guardian-agent/world.js');
      return async (m: import('../loop-agent/runtime.js').VoiceMessage) => {
        const now = new Date();
        const ports = liveCapacityDoorPorts(policy, { now, extraStatus: () => { const s = readPulseSnapshot(stateRoot()); return s ? [`pulse ${s.at.slice(11, 16)}Z`, ...renderWorld(s.world).split('\n')] : ['pulse 없음']; } });
        return capacityDoor({ ...m, body: m.rawBody ?? m.body }, policy, ports, now);
      };
    } catch { return null; }
  })();
  try {
    return await liveOwnInboxPass(GUARDIAN_ID, { stateRoot: stateRoot(), now: new Date(), fallback: { address: 'GUARDIAN', l0: GUARDIAN_SUPERVISOR }, l0: GUARDIAN_SUPERVISOR,
      voice: async (m) => {
        const a = await door?.(m);
        if (a) return { reply: a.reply, refs: [...a.refs], folded: false };
        if (!live) { const reap = await import('../kit/reap/index.js'); live = (await import('../guardian-agent/live.js')).guardianLive(new Date(), probes?.(), { procs: reap.listProcs, registry: reap.remoteRegistry, later: true }); built = true; }
        return voiceOnce(live, { id: m.id, from: m.from, body: m.body, at: m.at, channel: m.channel });
      } });
  } finally { if (built) (live as Live | null)?.close(); }
}
