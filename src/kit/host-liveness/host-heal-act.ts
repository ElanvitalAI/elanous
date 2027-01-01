import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadActDoors, runActDoor, type ActDoor } from '../elan-organ/act-doors.js';
import type { WorldHostCognitionEvent } from '../../resource-ledger/world-ledger-events.js';
import { failureClassOf, type ProbeFailureClass } from './observations.js';
const DEFAULT_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/host-liveness.yaml');
const MIN_MS = 60_000; // not-policy: unit conversion
export const HEAL_ORGAN = 'guardian';
export const HEAL_DOORS = { reup: 'host-tailnet-reup', routeAway: 'host-route-away' } as const;
export const HEAL_STEPS = ['reup', 'route', 'delegate', 'direct', 'route-away'] as const;
export type HealStep = typeof HEAL_STEPS[number];
export const HEAL_KEY = 'host-heal:';
export interface HostHealPolicy {
  readonly healClasses: readonly string[];
  readonly routeAwayClasses: readonly string[];
  readonly evidenceMaxAgeMin: number;
  readonly episodeMaxMin: number;
  readonly delegateTo: string;
  readonly delegateDueMin: number;
  readonly verifyAfterMin: number;
  readonly cannot: string;
  readonly reconnect: Readonly<Record<string, string>>;
  readonly route: string;
}
export function loadHostHealPolicy(path = DEFAULT_POLICY_PATH): HostHealPolicy {
  const doc = parseYaml(readFileSync(path, 'utf8')) as { host_heal_act?: Record<string, unknown>; host_doctor_tailnet_route?: { darwin_route?: string; reconnect?: Record<string, unknown> } };
  const h = doc.host_heal_act;
  if (!h) throw new Error('host-liveness.yaml host_heal_act: missing');
  const strs = (k: string): string[] => { const v = h[k]; if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && x)) throw new Error(`host_heal_act.${k}: a list of class names`); return v as string[]; };
  const num = (k: string, min = 0): number => { const v = h[k]; if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isSafeInteger(v)) throw new Error(`host_heal_act.${k}: a number ≥ ${min}`); return Math.max(min, v); };
  const str = (k: string): string => { const v = h[k]; if (typeof v !== 'string' || !v.trim()) throw new Error(`host_heal_act.${k}: text`); return v; };
  const rc = doc.host_doctor_tailnet_route?.reconnect ?? {};
  const reconnect: Record<string, string> = {};
  for (const [k, v] of Object.entries(rc)) if (typeof v === 'string' && v.trim()) reconnect[k] = v;
  if (!Object.keys(reconnect).length) throw new Error('host_doctor_tailnet_route.reconnect: missing');
  const route = doc.host_doctor_tailnet_route?.darwin_route;
  if (typeof route !== 'string' || !route.trim()) throw new Error('missing darwin_route');
  return { healClasses: strs('heal_classes'), routeAwayClasses: strs('route_away_classes'), evidenceMaxAgeMin: num('evidence_max_age_min', 1), episodeMaxMin: num('episode_max_min', 1),
    delegateTo: str('delegate_to'), delegateDueMin: num('delegate_due_min', 1),
    verifyAfterMin: num('verify_after_min', 1), cannot: str('cannot'), reconnect, route };
}
const PRIVATE_V4 = /^(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/u;
export const isPrivateLan = (ip: string | null | undefined): ip is string => !!ip && PRIVATE_V4.test(ip) && ip.split('.').every(o => Number(o) <= 255);
export interface HealInput {
  readonly host: string;
  readonly health: string | null;
  readonly downSince: string | null;
  readonly evidence: { readonly class: ProbeFailureClass; readonly alt: string | null; readonly at: string } | null;
  readonly lanAddress: string | null;
  readonly tcpAfter?: (since: Date) => boolean | null;
}
export function tcpAfterOf(events: readonly { event: string }[], host: string): (since: Date) => boolean | null {
  return since => {
    let best: { t: number; ok: boolean | null } | null = null;
    for (const e of events) {
      if (e.event !== 'world-host-observation') continue;
      const o = e as unknown as { host: string; signal: string; ok: boolean; at: string; detail?: string };
      const t = Date.parse(o.at);
      if (o.host !== host || o.signal !== 'ssh' || !(t >= since.getTime())) continue;
      // A failed local probe is not evidence that the remote repair failed. Keep it as the newest
      // reading so an older success or failure cannot stand in for an unmeasured verification.
      if (!o.ok && ['probe-command-failed', 'unknown'].includes(failureClassOf(o) ?? '')) {
        if (!best || t > best.t) best = { t, ok: null };
      } else if (!best || t > best.t) best = { t, ok: o.ok };
    }
    return best ? best.ok : null;
  };
}
export interface HealHistoryRow { readonly step: HealStep; readonly at: string; readonly ok: boolean; readonly darwin: boolean; readonly due: string | null }
export function healHistory(events: readonly { event: string }[], host: string): HealHistoryRow[] {
  const out: HealHistoryRow[] = [];
  for (const e of events) {
    if (e.event !== 'world-host-cognition') continue;
    const c = e as WorldHostCognitionEvent;
    if (c.host !== host || !c.changeKey.startsWith(`${HEAL_KEY}${host}:`)) continue;
    const step = c.changeKey.slice(`${HEAL_KEY}${host}:`.length).split(':')[0] as HealStep;
    if (!(HEAL_STEPS as readonly string[]).includes(step)) continue;
    out.push({ step, darwin: c.action.includes('platform=Darwin'), at: c.at, ok: c.result === 'acted', due: /\bdue=(\S+)/u.exec(c.action)?.[1] ?? null });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
export interface HealPlan { readonly host: string; readonly step: HealStep | null; readonly why: string; readonly lan: string | null }
export function healLan(i: HealInput): string | null {
  const altIp = /^lan-ok\(([^)]+)\)$/u.exec(i.evidence?.alt ?? '')?.[1] ?? null;
  return isPrivateLan(i.lanAddress) ? i.lanAddress : isPrivateLan(altIp) ? altIp : null;
}
export function healEvidence(i: HealInput, p: HostHealPolicy, downHealth: string, now: Date): { readonly heal: boolean } | string {
  if (i.health !== downHealth) return `health ${i.health ?? 'unset'} — not down`;
  const ev = i.evidence;
  if (!ev) return '판별 불가 — no classified TCP self-probe failure (act 0 · fail closed)';
  const age = (now.getTime() - Date.parse(ev.at)) / MIN_MS;
  if (!Number.isFinite(age) || age < 0 || age > p.evidenceMaxAgeMin) return `판별 불가 — the newest classified probe is ${Number.isFinite(age) ? `${Math.round(age)}m` : 'undated'} old (> ${p.evidenceMaxAgeMin}m · act 0)`;
  // A verified LAN SSH path is independent evidence the host is running, even if tailnet reports offline.
  const heal = p.healClasses.includes(ev.class) || (ev.class === 'tailnet-offline' && /^lan-ok\([^)]+\)$/u.test(ev.alt ?? ''));
  if (!heal && !p.routeAwayClasses.includes(ev.class)) return `판별 불가 — class ${ev.class} is not a class the guardian repairs (act 0)`;
  return { heal };
}
export function planHostHeal(i: HealInput, history: readonly HealHistoryRow[], p: HostHealPolicy, downHealth: string, now: Date): HealPlan {
  const none = (why: string): HealPlan => ({ host: i.host, step: null, why, lan: null });
  const e = healEvidence(i, p, downHealth, now);
  if (typeof e === 'string') return none(e);
  const cls = i.evidence!.class; const lan = healLan(i);
  const from = i.downSince ? Date.parse(i.downSince) : now.getTime() - p.episodeMaxMin * MIN_MS;
  const ep = history.filter(r => Date.parse(r.at) >= from);
  // A newly discovered LAN path cannot bypass RES or the post-deadline super-cover levers.
  const d = [...ep].reverse().find(r => r.step === 'delegate' && r.ok);
  if (d) {
    const due = d.due ? Date.parse(d.due) : Date.parse(d.at) + p.delegateDueMin * MIN_MS;
    if (now.getTime() < due) return none(`${p.delegateTo} owns it until ${new Date(due).toISOString()} — the guardian keeps verifying`);
    return none(`${p.delegateTo} due passed — the super-cover door (super-cover.yaml GUARDIAN.delegated.${p.delegateTo}) pulls ${HEAL_DOORS.reup} → ${HEAL_DOORS.routeAway} → card`);
  }
  const has = (s: HealStep) => ep.some(r => r.step === s);
  if (e.heal && lan && !has('reup')) return { host: i.host, step: 'reup', why: `${cls} · second path ${lan} — reconnect the tailnet over it`, lan };
  const last = [...ep].reverse().find(r => r.step === 'reup' || r.step === 'route');
  if (last && (last.ok || last.darwin)) {
    const since = Date.parse(last.at) + p.verifyAfterMin * MIN_MS;
    const tcp = i.tcpAfter?.(new Date(since)) ?? null;
    if (tcp === null || now.getTime() < since) return none('verify-pending · waiting for a later alias probe');
    if (tcp) return none('TCP back · waiting for registry ready');
    if (last.step === 'reup' && last.darwin && e.heal && lan)
      return { host: i.host, step: 'route', why: 'Darwin TCP still blocked after reconnect · check CGNAT over ' + lan, lan };
  }
  const physical = cls === 'tailnet-offline' || cls === 'timeout'
    ? ` · ${/^lan-ok\(/u.test(i.evidence?.alt ?? '') ? 'power on (LAN SSH answered) · LAN reachable' : 'power unknown · LAN reachability unknown'} · Wake unavailable/unmeasured; check power and network, press the power button if needed, then verify tailnet and SSH port 22`
    : '';
  const repair = last ? ` · ${last.step} attempt ${last.ok ? 'completed but SSH remains down' : 'failed'}` : '';
  return { host: i.host, step: 'delegate', why: `${cls}${e.heal && lan ? ' · the reconnect did not bring the alias TCP back' : lan ? '' : ' · no second path'}${physical}${repair} — ${p.delegateTo} with a due`, lan: null };
}
export interface HealPorts {
  reup(host: string, lan: string, route: boolean): { readonly ok: boolean; readonly detail: string };
  routeAway(host: string): { readonly ok: boolean; readonly detail: string };
  delegate(host: string, due: string, why: string): boolean;
  record(rows: readonly WorldHostCognitionEvent[]): void;
}
export interface HealResult { readonly host: string; readonly step: HealStep | null; readonly ok: boolean; readonly why: string }
function actRung(o: { readonly now: Date; readonly stateRoot: string; readonly ports: HealPorts; readonly doors: readonly ActDoor[] }, h: HealInput, step: 'reup' | 'route' | 'direct' | 'route-away', lan: string | null, why: string): HealResult {
  const id = step === 'route-away' ? HEAL_DOORS.routeAway : HEAL_DOORS.reup;
  const door = o.doors.find(d => d.id === id);
  if (!door) return { host: h.host, step, ok: false, why: `no act door organs.guardian.decisions.${id} — act 0` };
  if (step !== 'route-away' && !lan) return { host: h.host, step, ok: false, why: 'no second path (ledger lanAddress · probe-proved private LAN IP) — act 0' };
  let detail = '';
  const r = runActDoor({ stateRoot: o.stateRoot, organ: HEAL_ORGAN, door, now: o.now, items: [{ id: h.host, version: `${step}@${h.evidence?.at ?? o.now.toISOString()}`, why: why.slice(0, 300) }],
    port: { run: () => {
      const x = step === 'route-away' ? o.ports.routeAway(h.host) : o.ports.reup(h.host, lan!, step === 'route');
      detail = x.detail;
      return { ok: x.ok, detail: x.detail };
    } } });
  if (r.busy || r.breaker || r.remembered || !r.acted.length) return { host: h.host, step, ok: false, why: r.busy ? 'door lock busy — act 0' : r.breaker ? `${id} breaker — act 0 this hour` : r.remembered ? `${id} refused this hour — act 0` : `${id} cap ${door.perHourMax}/h — act 0` };
  const ok = r.acted[0]!.ok;
  const action = step === 'route-away' ? `route-away (${detail || 'no detail'}) · undo ${r.undoFile ?? '-'}`
    : `${step === 'direct' ? 'direct (RES due passed) ' : ''}tailnet ${step} over ${lan} (${detail || 'no detail'}) · verify-pending (the alias TCP self-probe on a later tick) · undo ${r.undoFile ?? '-'}`;
  const at = o.now.toISOString();
  o.ports.record([{ event: 'world-host-cognition', at, by: 'GUARDIAN', host: h.host, changeKey: `${HEAL_KEY}${h.host}:${step}:${at}`, cognition: why.slice(0, 1000), action: action.slice(0, 1000), result: ok ? 'acted' : 'failed' }]);
  return { host: h.host, step, ok, why: `${why} → ${action}` };
}
export function runHostHeal(o: { readonly now: Date; readonly stateRoot: string; readonly policy: HostHealPolicy; readonly downHealth: string; readonly hosts: readonly HealInput[];
  readonly events: readonly { event: string }[]; readonly ports: HealPorts; readonly doors?: readonly ActDoor[] }): HealResult[] {
  let doors: readonly ActDoor[];
  try { doors = o.doors ?? loadActDoors(HEAL_ORGAN); } catch (e) { return o.hosts.map(h => ({ host: h.host, step: null, ok: false, why: `coordinator-authority.yaml refused — act 0: ${String(e).slice(0, 160)}` })); }
  const out: HealResult[] = [];
  for (const h of o.hosts) {
    const plan = planHostHeal(h, healHistory(o.events, h.host), o.policy, o.downHealth, o.now);
    if (!plan.step) { out.push({ host: h.host, step: null, ok: false, why: plan.why }); continue; }
    if (plan.step === 'reup' || plan.step === 'route') { out.push(actRung({ ...o, doors }, h, plan.step, plan.lan, plan.why)); continue; }
    const at = o.now.toISOString();
    const due = new Date(o.now.getTime() + o.policy.delegateDueMin * MIN_MS).toISOString();
    const ok = o.ports.delegate(h.host, due, plan.why);
    const action = `delegate ${o.policy.delegateTo} due=${due} · the guardian keeps verifying · past the due the super-cover door pulls ${HEAL_DOORS.reup} → ${HEAL_DOORS.routeAway} → card`;
    o.ports.record([{ event: 'world-host-cognition', at, by: 'GUARDIAN', host: h.host, changeKey: `${HEAL_KEY}${h.host}:delegate:${at}`, cognition: plan.why.slice(0, 1000), action: action.slice(0, 1000), result: ok ? 'acted' : 'failed' }]);
    out.push({ host: h.host, step: 'delegate', ok, why: `${plan.why} → ${action}` });
  }
  return out;
}
export const delegateRxId = (host: string, now: Date): string => `${HEAL_KEY}${host}:delegate:${now.toISOString().slice(0, 10)}`;
export const hostOfDelegateRx = (id: string): string | null => /^host-heal:([^:]+):delegate:/u.exec(id)?.[1] ?? null;
export type HealLeverBody = (stateRoot: string, rx: { readonly id: string }, now: Date) => { readonly ok: boolean; readonly why: string };
export function hostHealLeverBodies(o: { readonly policy: HostHealPolicy; readonly downHealth: string; readonly ports: HealPorts;
  readonly input: (host: string, now: Date) => HealInput | null; readonly doors?: readonly ActDoor[] }): Record<string, HealLeverBody> {
  const body = (step: 'direct' | 'route-away'): HealLeverBody => (stateRoot, rx, now) => {
    const host = hostOfDelegateRx(rx.id);
    if (!host) return { ok: false, why: `rx ${rx.id} is not a host-heal delegation — act 0` };
    const h = o.input(host, now);
    if (!h) return { ok: false, why: `${host} not in the registry — act 0` };
    if (h.health !== o.downHealth) return { ok: true, why: `${host} ${h.health ?? 'unset'} — not down any more (nothing to do)` };
    let doors: readonly ActDoor[];
    try { doors = o.doors ?? loadActDoors(HEAL_ORGAN); } catch (e) { return { ok: false, why: `coordinator-authority.yaml refused — act 0: ${String(e).slice(0, 160)}` }; }
    const e = healEvidence(h, o.policy, o.downHealth, now);
    if (typeof e === 'string') return { ok: false, why: e };
    if (step === 'direct' && !e.heal) return { ok: false, why: `class ${h.evidence!.class} — a reconnect does not repair it (route-away next)` };
    const r = actRung({ now, stateRoot, ports: o.ports, doors }, h, step, step === 'direct' ? healLan(h) : null, `${o.policy.delegateTo} due passed (${rx.id}) — the guardian acts itself`);
    return { ok: r.ok, why: r.why };
  };
  return { [HEAL_DOORS.reup]: body('direct'), [HEAL_DOORS.routeAway]: body('route-away') };
}
/* eslint-disable @typescript-eslint/no-require-imports */
interface LiveCtx { readonly now: Date; readonly stateRoot: string; readonly path: string; readonly policy: HostHealPolicy; readonly obs: import('./observations.js').HostObservationPolicy }
function liveCtx(now: Date, stateRoot?: string, ledgerPath?: string): LiveCtx {
  const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const ob = require('./observations.js') as typeof import('./observations.js');
  return { now, stateRoot: stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot(),
    path: ledgerPath ?? rl.resourceLedgerPath(), policy: loadHostHealPolicy(), obs: ob.loadHostObservationPolicy() };
}
const lanOf = (c: LiveCtx, host: string): string | null => {
  try { return (require('../../fleet/host-doctor.js') as typeof import('../../fleet/host-doctor.js')).ledgerLanAddress(host, c.path, c.now) ?? null; } catch { return null; }
};
type HealSsh = (host: string, lan: string, cmd: string, timeoutSec: number) =>
  { status: number | null; stdout: string; stderr: string };
function livePorts(c: LiveCtx, o: { readonly post: ((key: string, to: string, body: string) => number | null) | null; readonly probes: readonly import('../../guardian-agent/hosts.js').HostProbe[] }, transport?: HealSsh): HealPorts {
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
  const { dirname } = require('node:path') as typeof import('node:path');
  const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const ob = require('./observations.js') as typeof import('./observations.js');
  const el = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
  const ssh: HealSsh = transport ?? ((host, lan, cmd, timeoutSec) => spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${c.obs.altPathTimeoutSec}`, '-o', `HostName=${lan}`, '-o', `HostKeyAlias=${host}`, '-o', 'StrictHostKeyChecking=yes', host, cmd],
    { encoding: 'utf8', timeout: timeoutSec * 1000 })); // not-policy: unit conversion
  const line = (s: unknown) => String(s ?? '').split('\n').map(l => l.trim()).filter(Boolean).at(-1) ?? '';
  return {
    reup: (host, lan, route) => {
      const q = (k: string) => c.policy.reconnect[k];
      if (!q('darwin') || !q('linux')) return { ok: false, detail: 'reconnect commands missing — act 0' };
      const script = route ? c.policy.route : `case "$(uname -s)" in Darwin) echo platform=Darwin; ${q('darwin')} ;; Linux) if grep -qi microsoft /proc/version 2>/dev/null; then ${q('wsl') ?? q('linux')} ; else ${q('linux')} ; fi ;; *) exit 97 ;; esac`;
      const r = ssh(host, lan, script, c.obs.probeTimeoutSec * 3);
      return { ok: r.status === 0, detail: `${!route && r.stdout?.split('\n').includes('platform=Darwin') ? 'platform=Darwin' : ''} rc ${r.status ?? 'none'}${line(r.stderr) ? ` ${line(r.stderr)}` : ''}` };
    },
    routeAway: (host) => {
      const lv = require('../../guardian-agent/live.js') as typeof import('../../guardian-agent/live.js');
      const hs = require('../../guardian-agent/hosts.js') as typeof import('../../guardian-agent/hosts.js');
      const pick = hs.pickHost(o.probes.filter(p => p.host !== host));
      const { recordHostDispatch } = require('../resource-facts/host-spread.js') as typeof import('../resource-facts/host-spread.js');
      if (pick.host && !recordHostDispatch(pick.host, 'host-heal-route-away', { stateRoot: c.stateRoot, nowMs: c.now.getTime() })) {
        return { ok: false, detail: 'host selection could not be recorded' };
      }
      try {
        mkdirSync(dirname(lv.routePath(c.stateRoot)), { recursive: true });
        writeFileSync(lv.routePath(c.stateRoot), JSON.stringify({ ...pick, why: `host-heal route-away ${host} · ${pick.why}`, at: c.now.toISOString() }));
      } catch (e) { return { ok: false, detail: `route write failed: ${String(e).slice(0, 120)}` }; }
      return { ok: true, detail: pick.host ? `new work → ${pick.host}` : 'route cleared (no other probed host) · the registry down keeps selectors off' };
    },
    delegate: (host, due, why) => {
      try {
        const p = el.loadElanLedgerPolicy();
        el.appendRxOnce(el.rxPath(c.stateRoot, 'guardian', {}, p), [el.rxRow({ id: delegateRxId(host, c.now), elan: 'HOST-LIVENESS', kpi: 'host_health', actor: c.policy.delegateTo,
          door: 'host-heal delegate', symptom: `${host} down — ${why}`.slice(0, 1000), due, verify: `probe:host-health:${host}=${c.obs.readyHealth}` }, c.now, p)]);
      } catch { return false; }
      o.post?.(delegateRxId(host, c.now), c.policy.delegateTo, `[수호자 → ${c.policy.delegateTo} · HOST-SELF-HEAL-ACT] ${host} down — ${why} · 기한 ${due} · 기한 안에 회복이 없으면 수호자가 직접(재연결 → route-away → OP 카드) · 수호자 권한 밖: ${c.policy.cannot}`);
      return true;
    },
    record: (rows) => { try { rl.recordWorldEvents(rows, c.path); } catch { /* the act row in acts.jsonl still names it */ } },
  };
}
export interface LiveHealInput { readonly now: Date; readonly downAging: readonly import('./observations.js').HostDownAging[];
  readonly post: (key: string, to: string, body: string) => number | null; readonly probes: readonly import('../../guardian-agent/hosts.js').HostProbe[];
  readonly stateRoot?: string; readonly ledgerPath?: string }

// Keep the synchronous act-door lock, undo and receipt together off the pulse thread.
const active = new Set<string>();
export async function liveHostHealAct({ post, ...input }: LiveHealInput): Promise<HealResult[]> {
  const key = input.stateRoot ?? '';
  if (!input.downAging.length || active.has(key)) return [];
  active.add(key);
  try {
    const worker = new Worker(new URL('./host-heal-worker.ts', import.meta.url), { type: 'module' });
    try {
      return await new Promise<HealResult[]>((resolve, reject) => {
        worker.onerror = e => reject(new Error(e.message));
        worker.onmessage = ({ data }: MessageEvent<HealWorkerMessage>) => {
          if ('error' in data) reject(new Error(data.error));
          else if ('results' in data) resolve(data.results);
          else { try { post(...data.mail); } catch { /* the durable Rx owns the hand-off */ } }
        };
        worker.postMessage(input);
      });
    } finally { worker.terminate(); }
  } finally { active.delete(key); }
}

export type HealWorkerMessage = { mail: [string, string, string] } | { results: HealResult[] } | { error: string };
export function runLiveHealBatch(o: LiveHealInput, transport?: HealSsh): HealResult[] {
  const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const wr = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
  const hr = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
  const batch = liveCtx(o.now, o.stateRoot, o.ledgerPath);
  const ob = require('./observations.js') as typeof import('./observations.js');
  // Keep the tick's clock origin, but count time blocked on earlier reconnects.
  const started = performance.now();
  return o.downAging.flatMap(({ host, downSince }, index) => {
    const now = index === 0 ? o.now : new Date(o.now.getTime() + (performance.now() - started));
    const c = { ...batch, now };
    const ports = livePorts(c, { post: o.post, probes: o.probes }, transport);
    const lanAddress = lanOf(c, host);
    let events: readonly import('../../resource-ledger/resource-ledger.js').ResourceLedgerEvent[];
    try { events = rl.readResourceLedgerShared(c.path); }
    catch { return [{ host, step: null, ok: false, why: 'ledger unreadable — act 0' }]; }
    const row = hr.hostRowOf(wr.foldWorld(events, now).actors, host);
    if (row && (!row.registered || row.state === 'retired')) {
      return [{ host, step: null, ok: false, why: `${host} retired or unregistered — act 0` }];
    }
    const health = row?.health ?? c.obs.downHealth;
    const [a] = ob.hostDownAging([{ host, health, reason: null, hq: false }], events, [], c.obs, now);
    const evidence = a?.class && a.classAt ? { class: a.class, alt: a.alt, at: a.classAt } : null;
    return runHostHeal({ now, stateRoot: c.stateRoot, policy: c.policy, downHealth: c.obs.downHealth, events, ports,
      hosts: [{ host, health, downSince: a?.downSince ?? downSince, evidence, lanAddress, tcpAfter: tcpAfterOf(events, host) }] });
  });
}
export interface HealLeverOptions { readonly ledgerPath?: string; readonly reup?: HealPorts['reup'] }
export function liveHostHealLeverBodies(o: HealLeverOptions = {}): Record<string, HealLeverBody> {
  const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const wr = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
  const hr = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
  const ob = require('./observations.js') as typeof import('./observations.js');
  const policy = loadHostHealPolicy(); const obs = ob.loadHostObservationPolicy();
  const wrap = (id: string): HealLeverBody => (stateRoot, rx, now) => {
    const c = liveCtx(now, stateRoot, o.ledgerPath);
    let events: readonly import('../../resource-ledger/resource-ledger.js').ResourceLedgerEvent[];
    try { events = rl.readResourceLedgerShared(c.path); }
    catch { return { ok: false, why: 'ledger unreadable — act 0' }; }
    // Reuse the guardian's measured load, including maintenance and HQ exclusions. Never re-probe over SSH here.
    const ports = livePorts(c, { post: null, get probes() {
      const { resourceFacts } = require('../resource-facts/facts.js') as typeof import('../resource-facts/facts.js');
      return resourceFacts({ ledgerPath: c.path, now, fresh: true }).hosts.flatMap(f => {
        const age = now.getTime() - Date.parse(f.loadAt ?? '');
        if (f.health !== 'healthy' || f.registryHealth !== obs.readyHealth || !(age >= 0 && age <= policy.evidenceMaxAgeMin * MIN_MS)) return [];
        return [{ host: f.host, hq: f.hq, paid: f.paid, reachable: true, load1: f.load1 ?? null, ncpu: f.ncpu }];
      });
    } });
    if (o.reup) ports.reup = o.reup;
    return hostHealLeverBodies({ policy, downHealth: obs.downHealth, ports, input: (host) => {
      const row = hr.hostRowOf(wr.foldWorld(events, now).actors, host);
      if (!row?.registered || row.state === 'retired') return null;
      const health = row.health ?? obs.readyHealth;
      const [a] = ob.hostDownAging([{ host, health, reason: null, hq: false }], events, [], obs, now);
      return { host, health, downSince: a?.downSince ?? null, lanAddress: lanOf(c, host),
        evidence: a?.class && a.classAt ? { class: a.class, alt: a.alt, at: a.classAt } : null };
    } })[id]!(stateRoot, rx, now);
  };
  return { [HEAL_DOORS.reup]: wrap(HEAL_DOORS.reup), [HEAL_DOORS.routeAway]: wrap(HEAL_DOORS.routeAway) };
}
/* eslint-enable @typescript-eslint/no-require-imports */
