// DR-TRIGGER-LIVENESS-DAILY (0.4.18 · P0 · owner GUARDIAN · 대표 12-16 «옮길 수 있는 트리거 길이 늘 살아 있어야») —
//   hq-failover liveness [--json] [--no-send]     (bun src/hq/dr-failover-door.ts liveness · the control host · once a day)
// S: the cloud move's trigger path is a chain of nine rings on the control host (ladder · DR bot · door · materials · names).
// C: nothing measured the whole chain — the ladder probed the wrong HQ for 45h (12-14~16) and the golden image stopped baking, unseen.
// Q: one read-only pass that says which ring is broken, every day, without the HQ?
// A: nine measurements against graphs/policies/hq-dr-failover-door.yaml `liveness` (+ hq-backup-chain.yaml rpo) → JSON or one line
//    → one ledger row (state_dir/liveness.jsonl) → one DR card only when a ring is broken. rc 0 all ok · 1 a ring broken or unmeasured.
// 세 얼굴: 관측 = the nine rings (ok · broken · unmeasured) · 판단 근거 = the policy limits printed per ring · 수복과 인계 = the DR card names
//          the broken ring and its owner hint; the fix is the owner's (this command never writes a decision, a request or starts a VM).
// ⛔ read-only · no secret printed (the bot token is read from config and used only in the getMe URL) · no host name literal.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { BACKUP_POLICY_PATH, GOLDEN_POLICY_PATH, homeIn, judgeDoor, kstSec, type Ctx, type DoorObservation, type DoorPorts } from './dr-failover-door.js';
import { kst } from './dr-ladder.js';

export interface TailnetPeer { HostName?: string; DNSName?: string; Online?: boolean; Created?: string }
/** The registrations that compete for the standby's name. More than one = the cloud HQ would boot under another name.
 *  A provisioning candidate (`<target>-stage-…`) counts only when it is newer than the holder of the name: then it is the node of the
 *  current boot disk. 12-22: `hq-cloud` was held by a node whose disk had been replaced on 12-16, and the disk in the VM was registered
 *  as a candidate. The older candidates have no VM and never come back. */
export function standbyClaimNames(target: string, peers: TailnetPeer[]): string[] | null {
  for (const p of peers) {
    const dns = typeof p?.DNSName === 'string' ? p.DNSName.split('.')[0] : '';
    const l = dns || p?.HostName;
    // An unidentified peer cannot prove the standby name is free.
    if (typeof l !== 'string' || !l.trim()) return null;
  }
  const label = (p: TailnetPeer) => ((p.DNSName ?? '').split('.')[0] || (p.HostName ?? '')).toLowerCase();
  const name = target.toLowerCase();
  const born = (p: TailnetPeer | undefined) => Date.parse(p?.Created ?? '') || 0;
  const show = (p: TailnetPeer) => `${label(p)}${p.Online ? '' : '(offline)'}`;
  const claims = peers.filter((p) => label(p) === name || (label(p).startsWith(`${name}-`) && /^\d+$/.test(label(p).slice(name.length + 1))));
  const newest = peers.filter((p) => label(p).startsWith(`${name}-stage-`)).sort((a, b) => born(b) - born(a))[0];
  const holder = claims.find((p) => label(p) === name);
  if (!newest || (holder && born(newest) <= born(holder))) return claims.map(show);
  return [...claims.map(show), ...(holder ? [] : [`${target}(unclaimed)`]), `${show(newest)} is the newer registration`];
}

export type RingState = 'ok' | 'broken' | 'unmeasured';
export interface Ring { id: string; state: RingState; text: string }
export interface LivenessReport { at: string; rings: Ring[]; broken: string[]; unmeasured: string[]; ok: boolean }

/** The bot's getMe through the DR channel of the control host config — {ok} only, the token never leaves this function. */
export type GetMe = (channel: string) => Promise<{ ok: boolean; why?: string }>;

export function liveGetMe(configDir: string, fetchImpl: typeof fetch = fetch): GetMe {
  return async (channel) => {
    let token = '';
    try {
      const cfg = JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8')) as { telegram?: { channels?: { name?: string; botToken?: string }[] } };
      token = cfg.telegram?.channels?.find((c) => c.name === channel)?.botToken ?? '';
    } catch { return { ok: false, why: 'config unreadable' }; }
    if (!token) return { ok: false, why: `no telegram channel ${channel}` };
    try {
      const r = await fetchImpl(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(15_000) });
      const j = await r.json() as { ok?: boolean; description?: string };
      return j.ok ? { ok: true } : { ok: false, why: `telegram ${r.status} ${j.description ?? ''}`.trim().slice(0, 120) };
    } catch { return { ok: false, why: 'getMe request failed' }; }
  };
}

const lastLines = (text: string): string[] => text.split('\n').filter((l) => l.trim()).reverse();

/** Measure the nine rings. Pure over the ports (every probe goes through c.ports.run / readText) — tests feed a fake control host. */
export async function measureLiveness(c: Ctx, observe: () => DoorObservation, getMe: GetMe): Promise<LivenessReport> {
  const { ports, lp, dp } = c; const L = dp.liveness;
  const now = ports.now();
  const rings: Ring[] = [];
  const add = (id: string, state: RingState, text: string) => rings.push({ id, state, text });
  const o = observe();

  // ①② the ladder's newest live tick · and it probed the lease holder (the 12-14 45h «HQ = hq-cloud» false-healthy shape).
  let ladderRow: { at?: string; obs?: { hq?: { host?: string }; standby?: { ping?: boolean | null; viewAgeSec?: number | null } } } | null = null;
  try {
    for (const line of lastLines(ports.readText(join(homeIn(ports.home, lp.paths.stateDir), 'ledger.jsonl')))) {
      try { const r = JSON.parse(line); if (r.source === 'live' && r.obs) { ladderRow = r; break; } } catch { /* torn line */ }
    }
  } catch { ladderRow = null; }
  const ladderAt = ladderRow ? kstSec(ladderRow.at) : null;
  if (ladderAt === null) add('ladder-fresh', 'unmeasured', 'no readable live ladder row in the DR ledger');
  else {
    const age = Math.ceil((now - ladderAt) / 60);
    add('ladder-fresh', age <= L.ladderMaxAgeMin ? 'ok' : 'broken', `ladder last live tick ${age}m ago (limit ${L.ladderMaxAgeMin}m)`);
  }
  const probed = ladderRow?.obs?.hq?.host ?? '';
  if (!ladderRow || !o.lease) add('ladder-probes-holder', 'unmeasured', `ladder row ${ladderRow ? 'ok' : 'missing'} · lease ${o.lease ? o.lease.holder : 'unreadable'}`);
  else add('ladder-probes-holder', probed === o.lease.holder ? 'ok' : 'broken', `ladder probes ${probed || '?'} · lease holder ${o.lease.holder}`);

  // ③ the DR bot poller is running and the bot answers getMe.
  const unit = ports.run('systemctl', ['--user', 'is-active', L.pollerUnit]);
  const active = unit.stdout.trim();
  const me = await getMe(dp.phone.channel);
  if (!me.ok) add('bot-poller', 'broken', `${L.pollerUnit} ${active || '?'} · getMe ✗ ${me.why ?? ''}`);
  else if (unit.status !== 0 && !active) add('bot-poller', 'unmeasured', `systemctl --user is-active ${L.pollerUnit} failed (rc ${unit.status}) · getMe ${me.ok ? 'ok' : `✗ ${me.why ?? ''}`}`);
  else add('bot-poller', active === 'active' && me.ok ? 'ok' : 'broken', `${L.pollerUnit} ${active || '?'} · getMe ${me.ok ? 'ok' : `✗ ${me.why ?? ''}`}`);

  // ④ the door's dry-run guards: everything but hq-down must be OK (hq-down STOP = a healthy HQ, the normal day).
  const j = judgeDoor(o, lp, dp);
  const stops = j.guards.filter((g) => !g.ok && g.id !== 'hq-down');
  const unread = stops.filter((g) => g.id === 'vm-stopped' && o.vm.status === null);
  add('door-dry-run', stops.length === 0 ? 'ok' : unread.length === stops.length ? 'unmeasured' : 'broken',
    stops.length === 0 ? `guards ${j.guards.length - 1}/${j.guards.length - 1} OK besides hq-down (${j.open ? 'door OPEN — the HQ is down by the ladder rule' : 'door CLOSED'})`
      : stops.map((g) => `${g.id}: ${g.text}`).join(' · '));

  // ⑤ golden image age (hq role family of guardian-daily-golden.yaml).
  try {
    const g = parse(ports.readText(GOLDEN_POLICY_PATH)) as { golden_roles?: { role?: string; family?: string; source?: { project?: string } }[] };
    const hq = (g.golden_roles ?? []).find((r) => r.role === 'hq');
    if (!hq?.family || !hq.source?.project) add('golden', 'unmeasured', 'golden policy has no hq family');
    else {
      const r = ports.run('gcloud', ['compute', 'images', 'describe-from-family', hq.family, '--project', hq.source.project, '--format=value(name,creationTimestamp)']);
      const [name, ts] = r.stdout.trim().split(/\s+/);
      const t = ts ? Date.parse(ts) : NaN;
      if (r.status !== 0 || !Number.isFinite(t)) add('golden', 'unmeasured', `golden ${hq.family} unreadable from this host`);
      else { const h = Math.ceil((now * 1000 - t) / 36e5); add('golden', h <= L.goldenMaxAgeH ? 'ok' : 'broken', `golden ${name} ${h}h old (limit ${L.goldenMaxAgeH}h)`); }
    }
  } catch { add('golden', 'unmeasured', 'golden policy unreadable'); }

  // ⑥ backup RPO from the first readable GCS LATEST (limits = hq-backup-chain.yaml rpo · one source).
  try {
    const b = parse(ports.readText(BACKUP_POLICY_PATH)) as { rpo?: { tail_min?: number; incr_min?: number; full_min?: number }; destinations?: { kind?: string; uri?: string; enabled?: boolean }[] };
    const lim = { tail: b.rpo?.tail_min, incr: b.rpo?.incr_min, full: b.rpo?.full_min };
    if (Object.values(lim).some(x => typeof x !== 'number' || !Number.isFinite(x) || x <= 0)) throw new Error('invalid RPO');
    let done = false;
    for (const d of (b.destinations ?? []).filter((x) => x.kind === 'gcs' && x.enabled !== false && x.uri)) {
      const r = ports.run('gcloud', ['storage', 'cat', `${d.uri}/LATEST.json`]);
      if (r.status !== 0) continue;
      let l: { full_at?: string; incr_at?: string; tail_at?: string; tail_checked_at?: string };
      try { l = JSON.parse(r.stdout); } catch { continue; }
      const ms = (...v: (string | undefined)[]) => { const f = v.map((x) => (x ? Date.parse(x) : NaN)).filter(Number.isFinite); return f.length ? Math.max(...f) : null; };
      const age = (m: number | null) => (m === null ? null : Math.ceil((now * 1000 - m) / 60000));
      const ages = { full: age(ms(l.full_at)), incr: age(ms(l.incr_at, l.full_at)), tail: age(ms(l.tail_at, l.tail_checked_at, l.incr_at, l.full_at)) };
      const over = (['tail', 'incr', 'full'] as const).filter((k) => typeof lim[k] === 'number' && (ages[k] === null || ages[k]! > lim[k]!));
      add('backup', over.length ? 'broken' : 'ok', `${d.uri} · tail ${ages.tail ?? '?'}m/${lim.tail}m · incr ${ages.incr ?? '?'}m/${lim.incr}m · full ${ages.full ?? '?'}m/${lim.full}m${over.length ? ` · over: ${over.join(',')}` : ''}`);
      done = true; break;
    }
    if (!done) add('backup', 'unmeasured', 'backup LATEST unreadable from this host');
  } catch { add('backup', 'unmeasured', 'backup policy unreadable'); }

  // ⑦ credential bundle: the newest object time in the cred bucket.
  {
    const r = ports.run('gcloud', ['storage', 'ls', '-l', '-r', L.credUri]);
    const times = [...r.stdout.matchAll(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\b/g)].map((m) => Date.parse(m[1]!)).filter(Number.isFinite);
    if (r.status !== 0 || !times.length) add('cred-bundle', 'unmeasured', `${L.credUri} unreadable from this host`);
    else { const m = Math.ceil((now * 1000 - Math.max(...times)) / 60000); add('cred-bundle', m <= L.credMaxAgeMin ? 'ok' : 'broken', `${L.credUri} newest object ${m}m old (limit ${L.credMaxAgeMin}m)`); }
  }

  // ⑧ standby: pings and its heartbeat view is fresh (the ladder's own measurement in its newest row).
  const sb = ladderRow?.obs?.standby;
  if (!c.standby) add('standby-view', 'unmeasured', 'no standby configured (hq.standby)');
  else if (!sb || sb.viewAgeSec === undefined) add('standby-view', 'unmeasured', `standby ${c.standby}: no ladder measurement`);
  else {
    const v = sb.viewAgeSec === null ? null : Math.ceil(sb.viewAgeSec / 60);
    add('standby-view', sb.ping === true && v !== null && v <= L.standbyViewMaxMin ? 'ok' : 'broken', `standby ${c.standby} ping ${sb.ping === true ? '✓' : sb.ping === false ? '✗' : '?'} · view ${v ?? '?'}m (limit ${L.standbyViewMaxMin}m)`);
  }

  // ⑨ tailnet name: the cloud target's name must be free of contention (an old node holding it → the booted VM becomes «<name>-1»).
  {
    const target = lp.promotion.cloudTarget;
    let peers: TailnetPeer[] | null = null;
    try {
      const status = ports.run('tailscale', ['status', '--json']);
      const s = JSON.parse(status.stdout || '{}') as { BackendState?: string; Peer?: Record<string, TailnetPeer> };
      peers = status.status === 0 && s.BackendState === 'Running' && s.Peer && typeof s.Peer === 'object' && !Array.isArray(s.Peer)
        ? Object.values(s.Peer) : null;
    } catch { peers = null; }
    const names = peers && standbyClaimNames(target, peers);
    if (!names) add('tailnet-name', 'unmeasured', 'tailscale status unreadable');
    else {
      // One offline holder is evidence that the name may be occupied, not proof of contention: report that we cannot tell and keep the green/no-card path.
      const soleOfflineHolder = names.length === 1 && names[0]!.endsWith('(offline)');
      add('tailnet-name', names.length <= 1 ? 'ok' : 'broken', names.length <= 1
        ? soleOfflineHolder ? `${target}: cannot tell whether the sole offline holder still owns the name`
          : `${target}: ${names[0] ?? 'free'}`
        : `${target} name contention: ${names.join(', ')} — the booted VM joins under another name: give ${target} to the node of its current boot disk`);
    }
  }

  const broken = rings.filter((r) => r.state === 'broken').map((r) => r.id);
  const unmeasured = rings.filter((r) => r.state === 'unmeasured').map((r) => r.id);
  return { at: kst(now).full, rings, broken, unmeasured, ok: broken.length === 0 && unmeasured.length === 0 };
}

export function livenessLine(r: LivenessReport): string {
  const okN = r.rings.filter((x) => x.state === 'ok').length;
  return `hq-failover liveness · ${r.at} · ${okN}/${r.rings.length} ok${r.broken.length ? ` · BROKEN ${r.broken.join(',')}` : ''}${r.unmeasured.length ? ` · unmeasured ${r.unmeasured.join(',')}` : ''}`;
}

/** The subcommand: measure → print → ledger row → a DR card when broken (or unmeasured, when the policy says so). */
export async function drLivenessMain(argv: readonly string[], c: Ctx, configDir: string, observe: () => DoorObservation, getMe: GetMe = liveGetMe(configDir)): Promise<number> {
  const r = await measureLiveness(c, observe, getMe);
  return publish(argv, c.ports, c.lp, c.out, r, c.dp.liveness.alertOnUnmeasured);
}

// The ladder owns the emergency channel and receipt path independently of the door thresholds.
export function reportPolicyFailure(argv: readonly string[], ports: DoorPorts, lp: Ctx['lp'], out: Ctx['out']) {
  const rings = ['ladder-fresh', 'ladder-probes-holder', 'bot-poller', 'door-dry-run', 'golden', 'backup', 'cred-bundle', 'standby-view', 'tailnet-name']
    .map(id => ({ id, state: 'unmeasured' as const, text: 'door policy unreadable or invalid' }));
  return publish(argv, ports, lp, out, { at: kst(ports.now()).full, rings, broken: [], unmeasured: rings.map(x => x.id), ok: false }, true);
}

async function publish(argv: readonly string[], ports: DoorPorts, lp: Ctx['lp'], out: Ctx['out'], r: LivenessReport, alertUnknown: boolean) {
  const bad = r.rings.filter(x => x.state === 'broken' || (alertUnknown && x.state === 'unmeasured'));
  const summary = livenessLine(r);
  const quote = (s: string) => /^[A-Za-z0-9_./:=+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
  const command = ['bun', 'src/hq/dr-failover-door.ts', ...argv].map(quote).join(' ');
  let card = null;
  if (bad.length && !argv.includes('--no-send')) {
    const text = bad.map(x => `• ${x.id}: ${x.text}`).join('\n');
    try { card = await ports.send(`🩺 DR trigger path · ${r.at} · ${bad.length} ring(s) need a fix\n${text}\nRun: hq-failover liveness (control host)`); }
    catch { card = { sent: false, why: 'DR delivery failed' }; }
  }
  const row = JSON.stringify({ ...r, summary, command, card });
  out(argv.includes('--json') ? row : summary);
  const dir = homeIn(ports.home, lp.paths.stateDir);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, lp.paths.livenessLedger), row + '\n');
  return r.ok ? 0 : 1;
}
