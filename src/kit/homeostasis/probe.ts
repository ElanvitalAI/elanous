// kit/homeostasis/probe — the off-HQ probe (대표 08:27 ④ · 08:34 «GUARDIAN 과 RUN-DOCTOR 는 같은 HQ 장애 영역 — 둘 다 본다»).
//
// HQ side (the OP watcher's outer pass): pick ONE remote host from world facts (healthy · not HQ · not preemptible · paid only when
// approved · first prefer_roles match) and push a compact pulse of the watched agents' homeostasis heartbeats there. Remote side
// (that host's own scheduler · `eln loop homeostasis probe --judge`): the pushed pulse older than stale_after_min = HQ stalled;
// fresh but every watched agent stale/late = both down. Either → ONE Telegram card from the remote (deduped there).
// E5: when the push itself fails (the probe host is gone too) the HQ pass that is still alive sends the card — whichever single
// node is left speaks, once per window.
//
// 세 얼굴: 관측 = <remote state>/homeostasis/probe/hq-pulse.json ⊕ the remote's cards.json / 판단 근거 = probe.stale_after_min /
//          수복과 인계 = one card with the commands to run from any surviving shell.
import type { Heartbeat } from './ledger.js';

export interface ProbeHost { readonly host: string; readonly hq: boolean; readonly health: string; readonly paid: boolean; readonly paidApproved: boolean; readonly preemptible?: boolean; readonly roles: readonly string[]; readonly priority: number }
export interface HqPulse {
  readonly schema: 'homeostasis.hq-pulse/1'; readonly hq: string; readonly at: string;
  readonly agents: Readonly<Record<string, { readonly hbAt: string | null; readonly status: string; readonly late: readonly string[] }>>;
}

/** The probe host: healthy · not HQ · not preemptible · paid only when approved · first role in prefer order, then priority. */
export function pickProbeHost(hosts: readonly ProbeHost[], preferRoles: readonly string[]): string | null {
  const ok = hosts.filter(h => h.health === 'healthy' && !h.hq && !h.preemptible && (!h.paid || h.paidApproved));
  const rank = (h: ProbeHost) => { const i = preferRoles.findIndex(r => h.roles.includes(r)); return i < 0 ? preferRoles.length : i; };
  return [...ok].sort((a, b) => rank(a) - rank(b) || a.priority - b.priority || a.host.localeCompare(b.host))[0]?.host ?? null;
}

export function buildPulse(hq: string, at: string, hbs: Readonly<Record<string, Heartbeat | null>>): HqPulse {
  const agents: Record<string, { hbAt: string | null; status: string; late: string[] }> = {};
  for (const [id, hb] of Object.entries(hbs)) agents[id] = { hbAt: hb?.at ?? null, status: hb?.status ?? 'none', late: (hb?.duties ?? []).filter(d => d.state === 'late').map(d => d.id) };
  return { schema: 'homeostasis.hq-pulse/1', hq, at, agents };
}

/** Remote judgement of the pushed pulse. Null pulse (never pushed) = nothing to judge (the HQ side cards a failed push). */
export function judgePulse(pulse: HqPulse | null, nowMs: number, staleAfterMin: number, hbStaleSec: number): { verdict: 'ok' | 'hq-stalled' | 'agents-down' | 'none'; line: string } {
  if (!pulse) return { verdict: 'none', line: 'no pulse pushed yet' };
  const age = (nowMs - Date.parse(pulse.at)) / 60_000;
  if (!(age <= staleAfterMin)) return { verdict: 'hq-stalled', line: `HQ(${pulse.hq}) 맥박 ${Math.round(age)}분 전 — HQ 전체 정지 의심` };
  const down = Object.entries(pulse.agents).filter(([, a]) => !a.hbAt || (Date.parse(pulse.at) - Date.parse(a.hbAt)) / 1000 > hbStaleSec || a.late.length > 0);
  if (down.length && down.length === Object.keys(pulse.agents).length) return { verdict: 'agents-down', line: `HQ(${pulse.hq}) 의 ${down.map(([id, a]) => `${id}${a.late.length ? `(${a.late.join(',')} 지연)` : '(맥박 없음)'}`).join(' · ')} 모두 정지` };
  return { verdict: 'ok', line: `HQ(${pulse.hq}) ok ${Math.round(age)}m` };
}

/** The off-HQ decision card — only what was observed for THIS verdict (no command hints · 대표 11:41). hq-stalled: the pushed pulse
 *  itself stopped (HQ cannot run its own ladder) · agents-down: HQ still pushes, every watched agent is down — the HQ-side ladder
 *  (re-tick · deputy · restart door) is running or spent there; the probe only reports what the pulse shows. */
export function probeCard(hq: string, line: string, verdict: 'hq-stalled' | 'agents-down' | 'push-failed'): string {
  if (verdict === 'hq-stalled') return `[homeostasis · off-HQ probe] ${line} · 관측: 본부가 맥박을 보내지 않음 · 결정 필요: 본부(${hq})를 되살릴지 또는 대기 본부로 넘길지`;
  if (verdict === 'push-failed') return `[homeostasis · HQ ${hq}] ${line} · 관측: 본부 안 감시 대상 에이전트 전부 정지 ⊕ off-HQ probe 로 맥박 전송 실패 · 결정 필요: 본부(${hq}) 에이전트들과 probe 호스트를 사람이 들여다볼지`;
  return `[homeostasis · off-HQ probe] ${line} · 관측: 본부 맥박은 오지만 감시 대상 에이전트 전부 정지 · 결정 필요: 본부(${hq}) 에이전트들을 사람이 들여다볼지`;
}
