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
import { BACKUP_POLICY_PATH, GOLDEN_POLICY_PATH, homeIn, judgeDoor, kstSec, type Ctx, type DoorObservation } from './dr-failover-door.js';
import { kst } from './dr-ladder.js';

export function standbyClaimNames(target: string, peers: { HostName?: string; DNSName?: string; Online?: boolean }[]): string[] {
  const esc = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${esc}(-\\d+|-stage-.*)?$`, 'i');
  const label = (p: { HostName?: string; DNSName?: string }) => (p.DNSName ?? '').split('.')[0] || (p.HostName ?? '');
  const claim = peers.filter((p) => re.test(label(p)));
  return claim.map((p) => `${label(p)}${p.Online ? '' : '(offline)'}`);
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
    } catch (e) { return { ok: false, why: String(e).slice(0, 120) }; }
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
    const age = Math.round((now - ladderAt) / 60);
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
      else { const h = Math.round((now * 1000 - t) / 36e5); add('golden', h <= L.goldenMaxAgeH ? 'ok' : 'broken', `golden ${name} ${h}h old (limit ${L.goldenMaxAgeH}h)`); }
    }
  } catch { add('golden', 'unmeasured', 'golden policy unreadable'); }

  // ⑥ backup RPO from the first readable GCS LATEST (limits = hq-backup-chain.yaml rpo · one source).
  try {
    const b = parse(ports.readText(BACKUP_POLICY_PATH)) as { rpo?: { tail_min?: number; incr_min?: number; full_min?: number }; destinations?: { kind?: string; uri?: string; enabled?: boolean }[] };
    const lim = { tail: b.rpo?.tail_min, incr: b.rpo?.incr_min, full: b.rpo?.full_min };
    let done = false;
    for (const d of (b.destinations ?? []).filter((x) => x.kind === 'gcs' && x.enabled !== false && x.uri)) {
      const r = ports.run('gcloud', ['storage', 'cat', `${d.uri}/LATEST.json`]);
      if (r.status !== 0) continue;
      let l: { full_at?: string; incr_at?: string; tail_at?: string; tail_checked_at?: string };
      try { l = JSON.parse(r.stdout); } catch { continue; }
      const ms = (...v: (string | undefined)[]) => { const f = v.map((x) => (x ? Date.parse(x) : NaN)).filter(Number.isFinite); return f.length ? Math.max(...f) : null; };
      const age = (m: number | null) => (m === null ? null : Math.round((now * 1000 - m) / 60000));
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
    else { const m = Math.round((now * 1000 - Math.max(...times)) / 60000); add('cred-bundle', m <= L.credMaxAgeMin ? 'ok' : 'broken', `${L.credUri} newest object ${m}m old (limit ${L.credMaxAgeMin}m)`); }
  }

  // ⑧ standby: pings and its heartbeat view is fresh (the ladder's own measurement in its newest row).
  const sb = ladderRow?.obs?.standby;
  if (!c.standby) add('standby-view', 'unmeasured', 'no standby configured (hq.standby)');
  else if (!sb || sb.viewAgeSec === undefined) add('standby-view', 'unmeasured', `standby ${c.standby}: no ladder measurement`);
  else {
    const v = sb.viewAgeSec === null ? null : Math.round(sb.viewAgeSec / 60);
    add('standby-view', sb.ping === true && v !== null && v <= L.standbyViewMaxMin ? 'ok' : 'broken', `standby ${c.standby} ping ${sb.ping === true ? '✓' : sb.ping === false ? '✗' : '?'} · view ${v ?? '?'}m (limit ${L.standbyViewMaxMin}m)`);
  }

  // ⑨ tailnet name: the cloud target's name must be free of contention (an old node holding it → the booted VM becomes «<name>-1»).
  {
    const target = lp.promotion.cloudTarget;
    let peers: { HostName?: string; DNSName?: string; Online?: boolean }[] | null = null;
    try {
      const s = JSON.parse(ports.run('tailscale', ['status', '--json']).stdout || '{}') as { Peer?: Record<string, { HostName?: string; DNSName?: string; Online?: boolean }> };
      peers = s.Peer ? Object.values(s.Peer) : null;
    } catch { peers = null; }
    if (!peers) add('tailnet-name', 'unmeasured', 'tailscale status unreadable');
    else {
      const names = standbyClaimNames(target, peers);
      add('tailnet-name', names.length <= 1 ? 'ok' : 'broken', names.length <= 1 ? `${target}: ${names[0] ?? 'free'}` : `${target} name contention: ${names.join(', ')} — remove the stale nodes or the booted VM joins as ${target}-1`);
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
  if (argv.includes('--json')) c.out(JSON.stringify(r, null, 1));
  else { c.out(livenessLine(r)); for (const x of r.rings) c.out(`  ${x.state === 'ok' ? 'OK   ' : x.state === 'broken' ? 'BROKEN' : '?    '} ${x.id.padEnd(20)} ${x.text}`); }
  const alert = r.broken.length > 0 || (c.dp.liveness.alertOnUnmeasured && r.unmeasured.length > 0);
  let card: { sent: boolean; why?: string } | null = null;
  if (alert && !argv.includes('--no-send')) {
    const bad = r.rings.filter((x) => x.state === 'broken' || (c.dp.liveness.alertOnUnmeasured && x.state === 'unmeasured'));
    card = await c.ports.send(`🩺 DR trigger path · ${r.at} · ${bad.length} ring(s) need a fix\n${bad.map((x) => `• ${x.id}: ${x.text}`).join('\n')}\nRun: hq-failover liveness (control host)`);
  }
  const dir = homeIn(c.ports.home, c.lp.paths.stateDir);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, c.dp.liveness.ledger), `${JSON.stringify({ ...r, card: card ? { sent: card.sent, why: card.why } : null })}\n`);
  return r.ok ? 0 : 1;
}
