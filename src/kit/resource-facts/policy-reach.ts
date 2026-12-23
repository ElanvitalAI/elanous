// kit/resource-facts/policy-reach — HQ's overrides on every host that runs work (HQ-POLICY-REACH).
// S: an override is a row in one host's ledger. C: the remote ledgers were empty, and empty read as «no ban» — 12-22 a ban set at HQ at
//    06:18 never arrived and ~3,500 paid credits left after it. Q: how does a host know what HQ decided, and that it knows?
// A: HQ sends its active overrides as one file over the ssh road it already owns; every reader takes that file next to its own ledger.
//    Observation: `eln policy reach ls` — revision and age per host. Judgment: a host whose file ran out keeps every ban it was ever told
//    and spends no paid credits; its subscriptions go on. Recovery: the fuel pass sends again, and names a host a ban has not reached.
// The file carries no secret. It is trusted because only HQ's ssh login can write it (owner-only file) — no new signature scheme.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { isInstalledExecution, prodInstanceRoot } from '../../instance/resolve.js';
import { isUnderTestRunner } from '../../oauth/store.js';
import { validLlmPolicyEvent, type LlmOverrideSet } from '../../resource-ledger/llm-policy-events.js';
import type { SshPort } from '../host-readiness/live.js';

const FILE = 'hq-policy.json';
const isBan = (o: Pick<LlmOverrideSet, 'action'>): boolean => o.action === 'skip' || o.action === 'credits_deny';
const sha = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex');

export interface PolicyBundle {
  /** HQ's clock when it was made (ms) — an older one never replaces a newer one, also after HQ moves to its standby. */
  readonly revision: number;
  readonly validUntil: string;
  readonly overrides: readonly LlmOverrideSet[];
  readonly sha256: string;
}

/** Pure: HQ's active overrides as one bundle. Landing overrides stay at HQ; an event-bound one leaves when HQ sees the event. */
export function policyBundle(active: readonly LlmOverrideSet[], nowMs: number, validMin: number): PolicyBundle {
  const overrides = active.filter(o => o.scope !== 'land-decide').map(({ untilEvent: _seenAtHq, ...o }) => o).sort((a, b) => (a.id < b.id ? -1 : 1));
  const body = { revision: nowMs, validUntil: new Date(nowMs + validMin * 60_000).toISOString(), overrides };
  return { ...body, sha256: sha(body) };
}
/** The bans of a bundle, whenever it was made — «has this ban arrived?». */
export const bansOf = (b: Pick<PolicyBundle, 'overrides'>): string => sha(b.overrides.filter(isBan).map(o => o.id)).slice(0, 12);

// ── the host that receives ──

/** The operating universe's file, also for a capsule or test universe on that host: a ban holds for every child. */
export function policyReachPath(): string {
  const ledger = process.env.RESOURCE_FACTS_LEDGER?.trim();
  if (ledger) return join(dirname(ledger), FILE);
  return join(isUnderTestRunner(process.env) ? elanousStateRoot() : prodInstanceRoot(), 'resource-facts', FILE);
}

function readBundle(path: string): PolicyBundle | null {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o022) !== 0))) return null;
    const { sha256, ...body } = JSON.parse(readFileSync(path, 'utf8')) as PolicyBundle;
    return sha256 === sha(body) && Number.isFinite(body.revision) && Number.isFinite(Date.parse(body.validUntil)) && body.overrides.every(o => validLlmPolicyEvent(o as never)) ? { ...body, sha256 } : null;
  } catch { return null; }
}

/** `none` = HQ never told this host anything · `stale` = it did, but not lately: its bans stay, everything else it said is dropped ·
 *  `unread` = it did, and neither copy can be read: what is banned is not known here. */
export interface ReachedPolicy { readonly status: 'fresh' | 'stale' | 'unread' | 'none'; readonly overrides: readonly LlmOverrideSet[]; readonly revision: number | null }
export function readReachedPolicy(nowMs: number, path = policyReachPath()): ReachedPolicy {
  const copies = [path, `${path}.prev`];   // the same word twice, so one damaged file loses nothing
  const b = copies.map(readBundle).filter((x): x is PolicyBundle => !!x).sort((x, y) => y.revision - x.revision)[0];
  if (!b) return { status: copies.some(c => existsSync(c)) ? 'unread' : 'none', overrides: [], revision: null };
  if (nowMs <= Date.parse(b.validUntil)) return { status: 'fresh', overrides: b.overrides, revision: b.revision };
  // A ban's own end is HQ's to confirm: while HQ is silent it does not lapse here.
  const held = new Date(nowMs + 60_000).toISOString();
  return { status: 'stale', revision: b.revision, overrides: b.overrides.filter(isBan).map(o => (o.until > held ? o : { ...o, until: held })) };
}

// ── HQ, who sends ──

/** Runs on the host, one at a time: keep the newer revision, swap both copies one step each, answer what the host holds now. */
export function reachScript(b: PolicyBundle, dir = '~/.elanous/resource-facts'): string {
  return `python3 - <<'PY'
import base64, fcntl, hashlib, json, os
text = lambda v: json.dumps(v, ensure_ascii=False, separators=(',', ':')).encode()
d = os.path.realpath(os.path.expanduser(${JSON.stringify(dir)}))
new = json.loads(base64.b64decode('${Buffer.from(JSON.stringify(b)).toString('base64')}'))
p = os.path.join(d, '${FILE}')
def intact(q):
    try:
        v = json.load(open(q))
        return v if hashlib.sha256(text({k: x for k, x in v.items() if k != 'sha256'})).hexdigest() == v['sha256'] else None
    except Exception: return None
os.makedirs(d, exist_ok=True)
# two sends at once: the second reads what the first wrote
lock = os.open(p + '.lock', os.O_RDWR | os.O_CREAT, 0o600)
fcntl.flock(lock, fcntl.LOCK_EX)
main, spare = intact(p), intact(p + '.prev')
held = max([v for v in (main, spare) if v], key=lambda v: v['revision'], default=None)
if not held or held['revision'] < new['revision']: held = new
for q, v in ((p + '.prev', spare), (p, main)):
    if v == held and os.stat(q).st_mode & 0o777 == 0o600: continue
    t = q + '.%d.tmp' % os.getpid()
    f = os.open(t, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.write(f, text(held))
    os.close(f)
    os.replace(t, q)
print('policy-reach=%d:%s' % (held['revision'], held['sha256']))
PY
`;
}

export interface HostReach { readonly bans?: string; readonly revision?: number; readonly okAt?: string; readonly error?: string; readonly errorAt?: string }
export interface ReachRecord { readonly revision: number; readonly bans: string; readonly bansSince: string; readonly hosts: Readonly<Record<string, HostReach>> }
const recordPath = (root: string): string => join(root, 'resource-facts', 'policy-reach.json');
export function readReachRecord(root = elanousStateRoot()): ReachRecord | null {
  try { return JSON.parse(readFileSync(recordPath(root), 'utf8')) as ReachRecord; } catch { return null; }
}

export interface ReachPorts {
  readonly active: () => readonly LlmOverrideSet[];
  readonly hosts: () => readonly string[];
  readonly ssh: SshPort;
  readonly validMin: number;
  readonly timeoutMs: number;
  readonly root: string;
  readonly now: () => number;
}
/** Send the bundle to every host at once and write down who holds it. */
export async function pushPolicyReach(p: ReachPorts): Promise<ReachRecord> {
  const at = p.now();
  const b = policyBundle(p.active(), at, p.validMin);
  const prior = readReachRecord(p.root);
  const bans = bansOf(b);
  const script = reachScript(b);
  const hosts = Object.fromEntries(await Promise.all(p.hosts().map(async (host): Promise<[string, HostReach]> => {
    const r = await p.ssh(host, script, p.timeoutMs);
    const [, rev, mark] = /^policy-reach=(\d+):([0-9a-f]{64})$/mu.exec(r.stdout) ?? [];
    const held = Number(rev);
    const when = new Date(p.now()).toISOString();
    if (r.status === 0 && held === b.revision && mark === b.sha256) return [host, { bans, revision: held, okAt: when }];
    const { error: _e, errorAt: _a, ...last } = prior?.hosts[host] ?? {};
    return [host, { ...last, errorAt: when, error: held > b.revision ? `the host holds a newer revision ${held}` : held === b.revision ? `the host holds other content under revision ${held}` : (r.stderr.trim().split('\n').at(-1) || `ssh rc=${r.status}`).slice(0, 160) }];
  })));
  const record: ReachRecord = { revision: b.revision, bans, bansSince: prior?.bans === bans ? prior.bansSince : new Date(at).toISOString(), hosts };
  if ((readReachRecord(p.root)?.revision ?? 0) > b.revision) return record;   // a later push already wrote its answer
  const file = recordPath(p.root);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record)}\n`); renameSync(tmp, file);
  return record;
}

/** Pure: hosts that do not hold HQ's bans although they have had `alertMin` to arrive. */
export const lateHosts = (r: ReachRecord | null, alertMin: number, nowMs: number): string[] =>
  !r || nowMs - Date.parse(r.bansSince) < alertMin * 60_000 ? [] : Object.entries(r.hosts).filter(([, h]) => h.bans !== r.bans).map(([h]) => h).sort();

/** The fuel pass: one notice per set of bans, again only when another host joins the list. */
export function watchPolicyReach(t: { record: ReachRecord | null; alertMin: number | undefined; now: Date; sent: Readonly<Record<string, string>>; mark(k: string, v: string): void; alert(body: string): boolean }): void {
  if (t.alertMin === undefined || !t.record) return;
  const late = lateHosts(t.record, t.alertMin, t.now.getTime());
  const key = `policy-reach-late:${t.record.bans}`;
  const told = new Set((t.sent[key] ?? '').split(','));
  if (!late.some(h => !told.has(h))) return;
  const why = late.map(h => `${h}(${t.record!.hosts[h]!.error ?? '응답 없음'})`).join(', ');
  if (t.alert(`본부가 건 구독 금지가 ${t.alertMin}분 넘게 닿지 않은 호스트: ${why}. 그 호스트는 마지막으로 받은 금지만 지킵니다. 확인: eln policy reach ls`)) t.mark(key, [...new Set([...told, ...late])].filter(Boolean).join(','));
}

/* eslint-disable @typescript-eslint/no-require-imports */
/** Only HQ sends: the operating universe of the host that owns the fleet's logins. Anything else has nothing to tell the others. */
export function liveReachPorts(installed = isInstalledExecution): ReachPorts | { readonly refused: string } {
  const root = elanousStateRoot();
  const { remoteHandHqEln } = require('../remote-hand/hq-ledger.js') as typeof import('../remote-hand/hq-ledger.js');
  const { isCodexTokenOwnerHost } = require('../../oauth/codex-owner-mirror.js') as typeof import('../../oauth/codex-owner-mirror.js');
  const { sameInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  if (isUnderTestRunner(process.env) || process.env.RESOURCE_FACTS_LEDGER?.trim() || !sameInstanceRoot(prodInstanceRoot(), root)) return { refused: 'not the operating universe' };
  // A source checkout can carry the operating state root in its environment (a seat pane does): only the installed build speaks for HQ.
  if (!installed()) return { refused: 'only the installed build sends' };
  if (remoteHandHqEln() || existsSync(policyReachPath()) || !isCodexTokenOwnerHost()) return { refused: 'this host is not HQ' };
  const D = require('./llm-decide.js') as typeof import('./llm-decide.js');
  const A = require('./llm-accounts.js') as typeof import('./llm-accounts.js');
  const H = require('../host-readiness/index.js') as typeof import('../host-readiness/index.js');
  const L = require('../host-readiness/live.js') as typeof import('../host-readiness/live.js');
  const { isWindowsHost } = require('../host-readiness/windows.js') as typeof import('../host-readiness/windows.js');
  const validMin = A.loadLlmAccountPack().pack?.overrides.reachValidMin;
  if (validMin === undefined) return { refused: 'overrides.reach_valid_min is not set' };
  const readiness = H.loadReadinessPolicy();
  return {
    root, validMin, timeoutMs: readiness.sweep.probeTimeoutS * 1000, now: Date.now, ssh: L.liveSsh,
    active: () => {
      const { events, warning } = D.readLocalLlmPolicyEvents();
      if (warning) throw new Error(warning);   // an unread ledger is not «no override»: send nothing, the hosts keep what they hold
      return D.foldOverrides(events, D.latestState(events), new Date()).active;
    },
    hosts: () => {
      const { resourceFacts } = require('./index.js') as typeof import('./index.js');
      return L.sweepTargets(resourceFacts().hosts, readiness).filter(h => !isWindowsHost(h.tags)).map(h => h.host);
    },
  };
}

/** `eln policy reach push` in its own process: neither a guardian pass nor a person setting a ban waits for a slow host. */
export function startPolicyReachPush(): boolean {
  if ('refused' in liveReachPorts()) return false;
  const { spawn } = require('node:child_process') as typeof import('node:child_process');
  const { elanousCliArgv } = require('../../instance/cli-bin.js') as typeof import('../../instance/cli-bin.js');
  const [cmd, ...pre] = elanousCliArgv();
  const child = spawn(cmd!, [...pre, 'policy', 'reach', 'push', '--send'], { detached: true, stdio: 'ignore', env: process.env });
  child.on('error', () => { /* the record keeps its old time; the next pass sends again */ });
  child.unref();
  return true;
}

/** Why nothing reads this override (null = something does). An override nobody reads looks like a ban and is none. */
export function overrideUnread(scope: string, action: string, providers: Readonly<Record<string, { readonly accounts: Readonly<Record<string, unknown>> }>>): string | null {
  if (scope === '*' || scope === 'land-decide') return null;
  const [provider, account, knob] = scope.split(':') as [string, string?, string?];
  if (provider === 'claude' && account && /^[0-9a-f]{8}$/u.test(account) && !knob) return action === 'skip' ? null : `only «skip» is read on a Claude login`;
  const row = providers[provider];
  if (!row) return `no account pack row for ${provider}`;
  return !account || account in row.accounts ? null : `${provider} has no account ${account} (${Object.keys(row.accounts).join(' · ')})`;
}
