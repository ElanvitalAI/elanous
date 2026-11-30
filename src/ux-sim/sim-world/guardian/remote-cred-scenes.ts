// SIM-WORLD guardian · REMOTE-CRED-MIRROR-FRESH (대표 11-30 05:2x «원격탭은 왜 codex 전체 자격 미러링을 하지 않아서 문제가 생기는데
// 방치하나 · 수호자 책임인가»). The REAL guardian pulse (runResidentPulse · the shipped agent.yaml · 열쇠지기 resource-check ·
// kit/case-ledger) over the GUARDIAN-WORLD device, with a fake remote disk per host: the probe reads it (metadata only), the
// owner-side push copies the owner's access token metadata onto it, the lease renew flips a lease live. Only the outside is fake
// (ssh · the two owner CLIs · the clock); the judge, the checks, the cards and the ladder are the product's.
// Every expectation is an independent literal (rule 11); the seed only moves numbers and orders that must not move a verdict.
//   GRD-KEYS-REMOTE-MIRROR — E1 a partial mirror (one account has config.toml but no auth.json) → one push → normal · no card ·
//                            E2 the owner refreshes (new exp) → the next pulse spawns the 열쇠지기 by event (before its 60-min
//                            cadence) → one push · E3 the push fails (ssh) → one card to OP after the failed act · no retry and
//                            no second card inside the window · the retry after it succeeds → case resolved ·
//                            E4 an unreachable host → no push, no card, counted 0 · E5 a mirror with auth but no config.toml →
//                            normal (named in the why only) — no push, no card (eln reads auth alone · no question)
//   GRD-KEYS-REMOTE-LEASE  — an expired xai lease → one renew → normal · a revoked lease left alone (no renew) · a renew refused
//                            (not allow-listed) → one card to OP
import type { CredentialIn } from '../../../guardian-agent/keys.js';
import { runResidentPulse, type PulseDeps, type PulseReport } from '../../../guardian-agent/pulse.js';
import { resetGuardianDef } from '../../../guardian-agent/def.js';
import type { RemoteAccount, RemoteLease, RemoteProbe } from '../../../kit/credential-keeper/remote-mirror.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';
import type { GuardianWorld } from './scenarios.js';

const DEVICE = 'GUARDIAN-WORLD';
// placeholder owner accounts: the owner store's bare `openai-codex` row is the mirror's `default` · the two named rows are scene names
const A0 = 'default'; const A1 = 'acct-b'; const A2 = 'acct-c';
const ACCTS = [A0, A1, A2] as const;
const T0 = new Date('2026-11-30T00:00:00.000Z'); // 09:00 KST
// 출처: sim clock units — one minute / one hour / one day in ms (time units, not tuning bounds)
const MIN = 60_000; const H = 60 * MIN; const D = 24 * H;
const at = (m: number) => new Date(T0.getTime() + m * MIN);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const between = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
const shuffle = <T>(r: () => number, xs: readonly T[]): T[] => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; };

interface Disk { reachable: boolean; accounts: Map<string, RemoteAccount>; leases: Map<string, RemoteLease> }
interface RemoteWorld {
  disks: Map<string, Disk>;
  pushes: Array<{ host: string; at: string }>; renews: Array<{ host: string; names: string[]; at: string }>;
  failPush: Set<string>; refuseRenew: Set<string>;
  /** OWNER-ACCOUNT-DISTINCT: the account-id hash per owner home (placeholder tags) */
  tags: Record<string, string>;
  owner: Record<string, { expiresAt: number; lastRefresh: string }>;
}

/** The owner's three codex homes as the 열쇠지기's credentials port gives them (fresh — the owner-side refresh is not due). */
function ownerCreds(rw: RemoteWorld): CredentialIn[] {
  const row = (provider: string, account: string, home: string): CredentialIn => ({ provider, connected: true, expiresAt: rw.owner[account]!.expiresAt, lastRefresh: rw.owner[account]!.lastRefresh, home, refreshable: true });
  return [row('openai-codex', A0, '/sim/home-0'), row(`openai-codex:${A1}`, A1, '/sim/home-1'), row(`openai-codex:${A2}`, A2, '/sim/home-2')];
}
const mirrored = (rw: RemoteWorld, account: string, config = true): RemoteAccount => ({ account, auth: true, config, expiresAt: rw.owner[account]!.expiresAt, lastRefresh: rw.owner[account]!.lastRefresh, mtimeMs: T0.getTime(), refresh: false });

function remoteDeps(w: GuardianWorld, rw: RemoteWorld, now: Date): PulseDeps {
  w.creds = ownerCreds(rw);
  return {
    ...w.deps(now),
    accountTag: (home) => rw.tags[home] ?? null,
    remoteHosts: () => [...rw.disks.keys()],
    remoteProbe: (host): RemoteProbe | null => { const d = rw.disks.get(host); return d?.reachable ? { accounts: [...d.accounts.values()], leases: [...d.leases.values()] } : null; },
    mirrorPush: (host) => {
      rw.pushes.push({ host, at: now.toISOString() });
      if (rw.failPush.has(host)) return { ok: false, line: 'codex mirror push 실패: CODEX_MIRROR_DELIVERY_FAILED (reason=SSH_FAILED; rc=255)' };
      const d = rw.disks.get(host)!;
      for (const a of ACCTS) d.accounts.set(a, { ...mirrored(rw, a, d.accounts.get(a)?.config ?? false), mtimeMs: now.getTime() });
      return { ok: true, line: `OAuth 접근 미러 설치 완료 · host=${host} · codex=3 · refresh=미포함` };
    },
    leaseRenew: (host, names) => {
      rw.renews.push({ host, names: [...names], at: now.toISOString() });
      if (rw.refuseRenew.has(host)) return { ok: false, line: `lease renew rc=1 refused ${names.map(n => `${n.toLowerCase()}:not-allowlisted`).join(',')}` };
      const d = rw.disks.get(host)!;
      for (const n of names) { const k = n.toLowerCase(); const l = d.leases.get(k); if (l) d.leases.set(k, { ...l, state: 'live', expiresAt: new Date(now.getTime() + 3 * D).toISOString() }); }
      return { ok: true, line: 'lease renew rc=0' };
    },
  };
}
const pulse = (w: GuardianWorld, rw: RemoteWorld, now: Date): PulseReport => runResidentPulse(remoteDeps(w, rw, now));
const keysKpi = (r: PulseReport) => r.kpi.find(k => k.agent === 'keys') ?? null;
const remotePosts = (w: GuardianWorld, prefix: string) => w.posts.filter(p => p.key.startsWith(prefix));

function newRemoteWorld(r: () => number): RemoteWorld {
  const exp = T0.getTime() + between(r, 6, 9) * D;
  const last = new Date(T0.getTime() - between(r, 1, 20) * H).toISOString();
  return { disks: new Map(), pushes: [], renews: [], failPush: new Set(), refuseRenew: new Set(), tags: { '/sim/home-0': 'tag-000000a0', '/sim/home-1': 'tag-000000a1', '/sim/home-2': 'tag-000000a2' },
    owner: { [A0]: { expiresAt: exp, lastRefresh: last }, [A1]: { expiresAt: exp - H, lastRefresh: last }, [A2]: { expiresAt: exp - 2 * H, lastRefresh: last } } };
}
function disk(rw: RemoteWorld, reachable: boolean, accounts: RemoteAccount[], leases: RemoteLease[] = []): Disk {
  return { reachable, accounts: new Map(accounts.map(a => [a.account, a] as const)), leases: new Map(leases.map(l => [l.cacheName, l] as const)) };
}

export const remoteCredScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRD-KEYS-REMOTE-MIRROR',
    title: '열쇠지기 · remote tab mirrors: partial (one account without auth) → one push → normal, no card · owner refresh → event spawn before the cadence → push · push fails → one OP card, no retry inside the window, retry succeeds → resolved · unreachable host untouched · auth without config.toml → normal, no push, no card',
    devices: [DEVICE],
    async run(ctx) {
      const w = ctx.device<GuardianWorld>(DEVICE);
      const rw = newRemoteWorld(ctx.random);
      // hosts in a seed order (the ledger order must not matter) · names are placeholders
      const [hp, hf, hu, hc] = shuffle(ctx.random, ['rhost-a', 'rhost-b', 'rhost-c', 'rhost-d']) as [string, string, string, string];
      rw.disks.set(hp, disk(rw, true, [mirrored(rw, A0), mirrored(rw, A1), { account: A2, auth: false, config: true, expiresAt: null, lastRefresh: null, mtimeMs: null, refresh: false }]));
      rw.disks.set(hf, disk(rw, true, [mirrored(rw, A0), mirrored(rw, A1)])); // the third account's directory is missing entirely
      rw.disks.set(hu, disk(rw, false, []));
      rw.disks.set(hc, disk(rw, true, [mirrored(rw, A0), mirrored(rw, A1), mirrored(rw, A2, false)]));
      rw.failPush.add(hf);
      try {
        // ① first pulse: every sub due (cadence) — E1 push ok · E3 push fails → card · E4 untouched · E5 normal
        const k1 = keysKpi(pulse(w, rw, T0));
        const p1 = rw.pushes.map(p => p.host).sort().join(',');
        const cards1 = remotePosts(w, 'guardian-remote-cred');
        // ② E3 inside the retry window: a pulse 10–25 min later spawns nothing new for keys (no event) → no retry, no card
        const mid = at(between(ctx.random, 10, 25));
        pulse(w, rw, mid);
        const p2 = rw.pushes.length;
        // ③ E2 the owner refreshes (new access token · last_refresh now) → the next pulse spawns the 열쇠지기 by event
        const refreshedAt = at(between(ctx.random, 27, 29));
        for (const a of ACCTS) rw.owner[a] = { expiresAt: refreshedAt.getTime() + 10 * D, lastRefresh: refreshedAt.toISOString() };
        rw.failPush.delete(hf);
        const ev = at(between(ctx.random, 31, 40)); // past the 30-min retry window of hf, well before the 60-min cadence
        const r3 = pulse(w, rw, ev);
        const p3 = rw.pushes.filter(p => p.at === ev.toISOString()).map(p => p.host).sort().join(',');
        const k3 = keysKpi(r3);
        const cards3 = remotePosts(w, 'guardian-remote-cred');
        const after = [hp, hf, hc].map(h => `${h}:${rw.disks.get(h)!.accounts.get(A2)?.expiresAt === rw.owner[A2]!.expiresAt}`).join(',');
        ctx.recorder.event('guardian:remote-mirror', { p1, p2, p3, cards1: cards1.map(c => c.key.split(':').slice(0, 2).join(':')), cards3: cards3.length, k1: k1?.value ?? null, k3: k3?.value ?? null, spawned3: r3.spawned });
        if (p1 !== [hp, hf].sort().join(',')) return fail('E1/E3-first-pushes', p1);
        if (rw.disks.get(hp)!.accounts.get(A2)?.auth !== true) return fail('E1-not-mirrored', JSON.stringify(rw.disks.get(hp)!.accounts.get(A2)));
        if (cards1.length !== 1) return fail('E3/E5-cards', cards1.map(c => c.key).join(','));
        const failCard = cards1[0]!;
        if (!failCard.key.startsWith(`guardian-remote-cred:${hf}:`) || failCard.to !== 'OP' || !failCard.body.includes(`[수호자·열쇠지기 · 원격 자격 미러 실패] ${hf} — auth 없음 acct-c`) || !failCard.body.includes('CODEX_MIRROR_DELIVERY_FAILED')) return fail('E3-card', `${failCard.key} ${failCard.body}`);
        if (k1?.ok !== false || !k1.value.endsWith('원격 미러 4 중 고장 1')) return fail('E3-kpi', `${k1?.ok} ${k1?.value ?? '-'}`);
        if (p2 !== 2) return fail('E3-retry-inside-window', String(p2));
        if (!r3.spawned.some(s => s.startsWith('keys('))) return fail('E2-no-event-spawn', r3.spawned.join(','));
        if (p3 !== [hp, hf, hc].sort().join(',')) return fail('E2-push-after-owner-refresh', p3);
        if (after !== `${hp}:true,${hf}:true,${hc}:true`) return fail('E2-mirror-not-new', after);
        if (cards3.length !== 1) return fail('second-card', cards3.map(c => c.key).join(','));
        if (k3?.ok !== true || !k3.value.endsWith('원격 미러 4 중 고장 0')) return fail('E3-resolved-kpi', `${k3?.ok} ${k3?.value ?? '-'}`);
        if (rw.pushes.some(p => p.host === hu)) return fail('E4-unreachable-pushed', JSON.stringify(rw.pushes));
        return { ok: true };
      } finally { resetGuardianDef(); }
    },
  },
  {
    id: 'GRD-KEYS-REMOTE-LEASE',
    title: '열쇠지기 · remote static leases: an expired xai lease (the remote key resolver fails closed) → one renew → normal · a revoked lease left alone · a refused renew (not allow-listed) → one card to OP · two owner homes on one account → one OP card (hash compare)',
    devices: [DEVICE],
    async run(ctx) {
      const w = ctx.device<GuardianWorld>(DEVICE);
      const rw = newRemoteWorld(ctx.random);
      const [ha, hb] = shuffle(ctx.random, ['rhost-a', 'rhost-b']) as [string, string];
      const expiredAt = at(-between(ctx.random, 60, 3000)).toISOString();
      const all = () => ACCTS.map(a => mirrored(rw, a));
      rw.disks.set(ha, disk(rw, true, all(), [{ cacheName: 'xai_api_key', id: 'xai', state: 'expired', expiresAt: expiredAt }, { cacheName: 'kis_app_key', id: 'kis', state: 'revoked', expiresAt: expiredAt }]));
      rw.disks.set(hb, disk(rw, true, all(), [{ cacheName: 'xai_api_key', id: 'xai', state: 'expired', expiresAt: expiredAt }]));
      rw.refuseRenew.add(hb);
      // OWNER-ACCOUNT-DISTINCT: the bare owner home was overwritten with the third account's login (11-28 22:04)
      rw.tags['/sim/home-0'] = rw.tags['/sim/home-2']!;
      try {
        const k = keysKpi(pulse(w, rw, T0));
        const dup = remotePosts(w, 'guardian-owner-account-dup');
        const renews = rw.renews.map(x => `${x.host}:${x.names.join('+')}`).sort().join(',');
        const cards = remotePosts(w, 'guardian-remote-lease');
        ctx.recorder.event('guardian:remote-lease', { renews, cards: cards.map(c => c.key.split(':').slice(0, 2).join(':')), dup: dup.length, k: k?.value ?? null, pushes: rw.pushes.length });
        if (renews !== [`${ha}:XAI_API_KEY`, `${hb}:XAI_API_KEY`].sort().join(',')) return fail('renew-calls', renews);
        if (rw.disks.get(ha)!.leases.get('xai_api_key')?.state !== 'live') return fail('not-renewed', JSON.stringify(rw.disks.get(ha)!.leases.get('xai_api_key')));
        if (rw.disks.get(ha)!.leases.get('kis_app_key')?.state !== 'revoked') return fail('revoked-touched', JSON.stringify(rw.disks.get(ha)!.leases.get('kis_app_key')));
        if (cards.length !== 1 || !cards[0]!.key.startsWith(`guardian-remote-lease:${hb}:`) || cards[0]!.to !== 'OP' || !cards[0]!.body.includes(`[수호자·열쇠지기 · 원격 임대 만료] ${hb} — XAI_API_KEY`) || !cards[0]!.body.includes('not-allowlisted')) return fail('refused-card', cards.map(c => `${c.key} ${c.body}`).join(' | '));
        if (rw.pushes.length !== 0) return fail('push-on-fresh-mirror', JSON.stringify(rw.pushes));
        if (dup.length !== 1 || dup[0]!.to !== 'OP' || !dup[0]!.key.startsWith('guardian-owner-account-dup:acct-c=default:') || !dup[0]!.body.includes('[수호자·열쇠지기 · 주인 홈 계정 겹침] acct-c=default')) return fail('owner-dup-card', dup.map(c => `${c.key} ${c.body}`).join(' | '));
        if (k?.ok !== false || !k.value.endsWith('원격 미러 2 중 고장 1 · 주인 홈 계정 겹침 1')) return fail('kpi', `${k?.ok} ${k?.value ?? '-'}`);
        return { ok: true };
      } finally { resetGuardianDef(); }
    },
  },
];
