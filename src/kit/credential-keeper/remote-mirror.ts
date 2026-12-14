// kit/credential-keeper/remote-mirror — REMOTE-CRED-MIRROR-FRESH (대표 11-30 05:2x «원격탭은 왜 codex 전체 자격 미러링을 하지 않아서
// 문제가 생기는데 방치하나 · 수호자 책임인가»).
// S: remote tab hosts (els/hosts.json · msb1 · minim5 …) run codex on the owner's refresh-free access mirror
//    (`eln codex mirror push <host>` · owner = mshq · memory codex-token-single-owner). The 열쇠지기 only looked at the owner's own
//    three homes («자격 3 · ✓»), so a remote host whose mirror was partial (an account with no auth.json), older than the owner's
//    latest refresh, or whose static key lease had expired (the TUI key resolver fails closed → every turn «Could not process
//    the request», measured on msb1 HAND-17 11-28 12:06 → 11-30 05:36) stayed broken while the guardian read green.
// C: nothing compared the remote disk with the owner; the 30-min ops cron only pushed and logged one truncated byte.
// Q: how does the guardian prove, per remote host, that the mirror is complete and fresh — values never read — and normalize it?
// A: this kit: one bounded metadata probe per host (names · JWT exp · last_refresh · file presence · lease meta state — no token
//    or key value leaves the remote python), a pure judge against the owner's own homes (policies from the caller's agent.yaml),
//    and the owner-side `eln codex mirror push` / `eln secret lease … --renew` as the normalize steps (the guardian's action
//    ports · verified by a re-probe).
//
// 세 얼굴: 관측 = remoteMirrorProbe (ssh · BatchMode · bounded) / 판단 근거 = judgeRemoteMirror (pure · agent.yaml numbers) /
//          수복과 인계 = mirror push ⊕ lease renew (owner host only) → re-probe → still abnormal = case → escalate to OP.

/** One account as the owner holds it (its own CODEX_HOME — metadata only). */
export interface OwnerAccount { readonly account: string; readonly expiresAt: number | null; readonly lastRefresh: string | null; readonly connected: boolean }
/** One mirrored account as the remote disk shows it. */
export interface RemoteAccount {
  readonly account: string; readonly auth: boolean; readonly config: boolean;
  readonly expiresAt: number | null; readonly lastRefresh: string | null; readonly mtimeMs: number | null;
  /** a refresh token on a mirror breaks the single-owner rule (it must be access-only) */
  readonly refresh: boolean;
}
/** One static lease meta on the remote (`<state>/secrets-lease/meta/<cacheName>.json`) — state only. */
export interface RemoteLease { readonly cacheName: string; readonly id: string | null; readonly state: 'live' | 'expired' | 'revoked' | 'invalid'; readonly expiresAt: string | null }
export interface RemoteProbe { readonly accounts: readonly RemoteAccount[]; readonly leases: readonly RemoteLease[] }
export interface RemoteMirrorPolicy {
  /** a mirrored access token with less than this left is stale (push the owner's newer one) */
  readonly minLeftH: number;
  /** the owner's token is newer than the mirror's by more than this → the owner refreshed after the last push */
  readonly lagMin: number;
  /** a live static lease with less than this left is renewed before it lapses (a lapsed one fails the remote resolver closed) */
  readonly leaseRenewBeforeH: number;
}
/** `refresh-leak` = a refresh token sits on a mirror copy (single-owner rule broken: the copy and the owner rotate the same
 *  token out from under each other · 12-13 owner-host seat-team copy). The owner's push rewrites the copy access-only (parent-host batch). */
export type MirrorState = 'ok' | 'partial' | 'refresh-leak' | 'stale' | 'config-missing' | 'unreachable';
export interface RemoteMirrorVerdict {
  readonly host: string;
  /** row status: the worst of mirror ⊕ lease (`unreachable` = not measured this spawn — normal, like the ops cron's SKIP) */
  readonly status: MirrorState | 'lease-dead';
  readonly mirror: MirrorState;
  readonly lease: 'ok' | 'dead' | 'unknown';
  readonly why: string;
  /** accounts with no auth.json on the remote · auth without config.toml · stale (lagging / expiring) · refresh token present */
  readonly missing: readonly string[]; readonly noConfig: readonly string[]; readonly stale: readonly string[]; readonly refreshLeak: readonly string[];
  /** expired or expiring (not revoked) static leases — the env names `eln secret lease <ENV> --to <host>` takes */
  readonly deadLeases: readonly string[];
  readonly minLeftH: number | null;
}

/** Owner store row → mirror account name (`openai-codex` = default · `openai-codex:<n>` = n · pack seat homes are not owners). */
export function ownerAccountName(provider: string): string | null {
  if (provider === 'openai-codex') return 'default';
  const m = /^openai-codex:([a-z0-9][a-z0-9_-]{0,31})$/u.exec(provider);
  return m ? m[1]! : null;
}

const H_MS = 3_600_000; const MIN_MS = 60_000; // 출처: time units (ms per hour / minute), not tuning bounds

/** Pure: the remote disk vs the owner's homes → one verdict. A null probe = unreachable (not measured). */
export function judgeRemoteMirror(host: string, probe: RemoteProbe | null, owner: readonly OwnerAccount[], nowMs: number, p: RemoteMirrorPolicy): RemoteMirrorVerdict {
  const empty = { missing: [], noConfig: [], stale: [], refreshLeak: [], deadLeases: [], minLeftH: null } as const;
  if (!probe) return { host, status: 'unreachable', mirror: 'unreachable', lease: 'unknown', why: 'not reachable (ssh) — not measured', ...empty };
  const expected = owner.filter(o => o.connected).map(o => o.account);
  const byName = new Map(probe.accounts.map(a => [a.account, a] as const));
  const missing = expected.filter(n => !byName.get(n)?.auth);
  const noConfig = expected.filter(n => byName.get(n)?.auth && !byName.get(n)!.config);
  const refreshLeak = probe.accounts.filter(a => a.refresh).map(a => a.account);
  const stale: string[] = []; let minLeft: number | null = null;
  for (const o of owner.filter(x => x.connected)) {
    const r = byName.get(o.account); if (!r?.auth) continue;
    const left = r.expiresAt === null ? null : (r.expiresAt - nowMs) / H_MS;
    if (left !== null) minLeft = minLeft === null ? left : Math.min(minLeft, left);
    const ownerNewer = o.expiresAt !== null && r.expiresAt !== null && o.expiresAt - r.expiresAt > p.lagMin * MIN_MS;
    const ownerRefreshedAfter = !!o.lastRefresh && !!r.lastRefresh && Date.parse(o.lastRefresh) - Date.parse(r.lastRefresh) > p.lagMin * MIN_MS;
    if (left === null || left < p.minLeftH || ownerNewer || ownerRefreshedAfter) stale.push(o.account);
  }
  // a revoked lease is a decision (tombstone) — left alone · an expired / soon-expiring one is a lapse the remote cannot survive
  const expiring = (l: RemoteLease) => l.state === 'live' && !!l.expiresAt && Date.parse(l.expiresAt) - nowMs < p.leaseRenewBeforeH * H_MS;
  const deadLeases = probe.leases.filter(l => l.state === 'expired' || expiring(l)).map(l => l.cacheName.toUpperCase());
  const mirror: MirrorState = missing.length ? 'partial' : refreshLeak.length ? 'refresh-leak' : stale.length ? 'stale' : noConfig.length ? 'config-missing' : 'ok';
  const lease = deadLeases.length ? 'dead' : 'ok';
  const status = mirror === 'partial' || mirror === 'refresh-leak' || mirror === 'stale' ? mirror : lease === 'dead' ? 'lease-dead' : mirror;
  const why = [
    missing.length ? `auth 없음 ${missing.join(',')}` : '', stale.length ? `낡음 ${stale.join(',')}` : '',
    noConfig.length ? `config.toml 없음 ${noConfig.join(',')}` : '', deadLeases.length ? `만료·만료 임박 임대 ${deadLeases.join(',')}` : '',
    refreshLeak.length ? `⚠ refresh 토큰 있음 ${refreshLeak.join(',')}` : '',
  ].filter(Boolean).join(' · ') || `미러 ${expected.length} 계정 신선 · 최소 ${minLeft === null ? '?' : Math.floor(minLeft)}h 남음`;
  return { host, status, mirror, lease, why, missing, noConfig, stale, refreshLeak, deadLeases, minLeftH: minLeft === null ? null : Math.floor(minLeft) };
}

/** The remote probe (python3 on the remote · stdin) — prints ONE JSON line of metadata. It decodes the access JWT for `exp`
 *  only and never prints a token or key value. Mirror root = the CLI mirror the owner's push installs. */
export const REMOTE_MIRROR_PROBE_PY = String.raw`
import json, os, glob, base64
h = os.path.expanduser('~')
root = os.path.join(h, '.elanous', 'remote-parent-credentials', 'cli-mirror')
def exp_of(t):
    try:
        s = t.split('.')[1]; s += '=' * (-len(s) % 4)
        e = json.loads(base64.urlsafe_b64decode(s)).get('exp')
        return int(e) * 1000 if isinstance(e, (int, float)) else None
    except Exception:
        return None
def acct(name, d):
    a = os.path.join(d, 'auth.json'); r = {'account': name, 'auth': False, 'config': os.path.isfile(os.path.join(d, 'config.toml')), 'expiresAt': None, 'lastRefresh': None, 'mtimeMs': None, 'refresh': False}
    try:
        j = json.load(open(a)); t = j.get('tokens') or {}
        acc = t.get('access_token')
        r['auth'] = isinstance(acc, str) and len(acc) > 0
        r['expiresAt'] = exp_of(acc) if r['auth'] else None
        r['lastRefresh'] = j.get('last_refresh') if isinstance(j.get('last_refresh'), str) else None
        r['refresh'] = isinstance(t.get('refresh_token'), str) and len(t.get('refresh_token')) > 0
        r['mtimeMs'] = int(os.path.getmtime(a) * 1000)
    except Exception:
        pass
    return r
out = {'accounts': [], 'leases': []}
if os.path.isdir(os.path.join(root, 'codex-default')): out['accounts'].append(acct('default', os.path.join(root, 'codex-default')))
for d in sorted(glob.glob(os.path.join(root, 'codex-accounts', '*'))):
    if os.path.isdir(d): out['accounts'].append(acct(os.path.basename(d), d))
import datetime
now = datetime.datetime.now(datetime.timezone.utc).isoformat()
for f in sorted(glob.glob(os.path.join(h, '.elanous', 'secrets-lease', 'meta', '*.json'))):
    name = os.path.basename(f)[:-5]
    try:
        m = json.load(open(f)); ex = m.get('expiresAt') if isinstance(m.get('expiresAt'), str) else None
        st = 'revoked' if m.get('revokedAt') else ('expired' if (ex is None or ex < now) else 'live')
        out['leases'].append({'cacheName': name, 'id': m.get('id') if isinstance(m.get('id'), str) else None, 'state': st, 'expiresAt': ex})
    except Exception:
        out['leases'].append({'cacheName': name, 'id': None, 'state': 'invalid', 'expiresAt': None})
print(json.dumps(out))
`;

const CACHE_NAME = /^[a-z0-9][a-z0-9_]{0,63}$/u;
const ACCOUNT = /^[a-z0-9][a-z0-9_-]{0,31}$/u;

/** Parse the probe's last JSON line — anything malformed is dropped (never trusted as «ok»): null = not measured. */
export function parseRemoteProbe(stdout: string): RemoteProbe | null {
  const line = stdout.trim().split('\n').pop() ?? '';
  let j: unknown; try { j = JSON.parse(line); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const o = j as { accounts?: unknown; leases?: unknown };
  if (!Array.isArray(o.accounts) || !Array.isArray(o.leases)) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  const accounts: RemoteAccount[] = [];
  for (const a of o.accounts as Array<Record<string, unknown>>) {
    if (!a || typeof a.account !== 'string' || !ACCOUNT.test(a.account)) continue;
    accounts.push({ account: a.account, auth: a.auth === true, config: a.config === true, expiresAt: num(a.expiresAt), lastRefresh: str(a.lastRefresh), mtimeMs: num(a.mtimeMs), refresh: a.refresh === true });
  }
  const leases: RemoteLease[] = [];
  for (const l of o.leases as Array<Record<string, unknown>>) {
    if (!l || typeof l.cacheName !== 'string' || !CACHE_NAME.test(l.cacheName)) continue;
    const state = l.state === 'live' || l.state === 'expired' || l.state === 'revoked' ? l.state : 'invalid';
    leases.push({ cacheName: l.cacheName, id: str(l.id), state, expiresAt: str(l.expiresAt) });
  }
  return { accounts, leases };
}

/** Live: one bounded ssh probe (BatchMode · ConnectTimeout) — null when the host does not answer or the output is not the probe's. */
export function remoteMirrorProbe(host: string, timeoutSec: number): RemoteProbe | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u.test(host)) return null;
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${Math.max(1, Math.min(timeoutSec, 10))}`, host, 'python3', '-'],
    { input: REMOTE_MIRROR_PROBE_PY, encoding: 'utf8', timeout: timeoutSec * 1000 });
  if (r.status !== 0 || typeof r.stdout !== 'string') return null;
  return parseRemoteProbe(r.stdout);
}

/** Live: the remote tab hosts = the registered els hosts (<state>/els/hosts.json · a person edits it · herdr entries are panes of
 *  this machine, not hosts). The ledger is the list — no host name lives in code. */
export function remoteTabHosts(stateRoot: string): string[] {
  try {
    const { elsHostsPath, loadHostRegistry } = require('../../els/hosts.js') as typeof import('../../els/hosts.js');
    return loadHostRegistry(elsHostsPath(stateRoot)).hosts.filter(h => h.kind !== 'herdr').map(h => h.name);
  } catch { return []; }
}

// OWNER-ACCOUNT-DISTINCT (coordinator 11-30 06:2x · 11-28 22:04 사고: default 홈이 third 계정으로 덮여 두 홈이 같은 계정) —
// the owner's homes must be different accounts. Only a short hash of the account id leaves the reader (never the id or a token).

/** `<codexHome>/auth.json` → a 12-hex tag of its account id (tokens.account_id, else the access JWT's chatgpt_account_id) · null = unknown. */
export function codexAccountTag(home: string, read: (p: string) => string = p => (require('node:fs') as typeof import('node:fs')).readFileSync(p, 'utf8')): string | null {
  try {
    const j = JSON.parse(read(`${home.replace(/\/+$/u, '')}/auth.json`)) as { tokens?: { account_id?: unknown; access_token?: unknown } };
    let id = typeof j.tokens?.account_id === 'string' && j.tokens.account_id ? j.tokens.account_id : null;
    if (!id && typeof j.tokens?.access_token === 'string') {
      try { const c = JSON.parse(Buffer.from(j.tokens.access_token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>; const a = c['https://api.openai.com/auth'] as { chatgpt_account_id?: unknown } | undefined; id = typeof a?.chatgpt_account_id === 'string' ? a.chatgpt_account_id : null; } catch { id = null; }
    }
    if (!id) return null;
    return (require('node:crypto') as typeof import('node:crypto')).createHash('sha256').update(id).digest('hex').slice(0, 12);
  } catch { return null; }
}

/** Pure: owner homes sharing one account tag → `a=b` groups (sorted) · unknown tags are not compared. */
export function duplicateOwnerAccounts(rows: ReadonlyArray<{ readonly account: string; readonly tag: string | null }>): string[] {
  const by = new Map<string, string[]>();
  for (const r of rows) if (r.tag) by.set(r.tag, [...(by.get(r.tag) ?? []), r.account]);
  return [...by.values()].filter(g => g.length > 1).map(g => [...g].sort().join('=')).sort();
}
