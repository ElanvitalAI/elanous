// ASK-ANSWERS-WHEN-READY (대표 12-22 «답을 빨리, 있는 자원 먼저, 모자라면 만들고 언제 준비되는지») — the answer that follows a refused scale-up.
//
// 12-22: the desk asked 66 times, 63 answers were «no candidate», and the machine the spot fleet then made for the ask was never named.
// This reads the spot fleet's own files and says one of three things: a host took it · one is being made, ready by when · nothing is
// being made, why and who opens it. A time comes only from machines that really became ready (`onboardedAt`, a real clock · `readyAt`
// is the start of the tick, 12 min early), with how many of the launches made it. A provider whose launches all failed makes nothing.
//
// 세 얼굴: 관측 = `supply` rows of gate-desk/capacity.jsonl ⊕ `eln job capacity` / 판단 근거 = eta (samples · ok of launched) ⊕ limit /
// 수복과 인계 = `next` names the door; a later or lost machine writes a new row with a new time.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { CapRow, RequestRow, SupplyRow } from '../gate-desk/capacity.js';
import type { SpotWorker } from '../../res-graphs/spot-workers.js';

const MIN = 60_000; // not-policy: unit conversion
export interface SupplyPolicy {
  readonly windowMin: number; readonly samplesMin: number; readonly samplesFew: number; readonly closedAfter: number; readonly denyMaxAgeMin: number; readonly askMaxAgeMin: number;
  /** First match on the refusal text names the door · the last row matches everything. */
  readonly next: readonly { readonly match: string; readonly door: string }[];
}
export function parseSupplyPolicy(text: string): SupplyPolicy {
  const s = (parse(text) as { capacity?: { supply_answer?: Record<string, unknown> } } | null)?.capacity?.supply_answer;
  const n = (k: string) => { const v = s?.[k]; if (typeof v !== 'number' || !(v >= 1)) throw new Error(`job-kinds.yaml capacity.supply_answer.${k} must be a number ≥ 1`); return v; };
  const next = s?.next as SupplyPolicy['next'] | undefined;
  if (!Array.isArray(next) || !next.length || next.some(r => typeof r?.match !== 'string' || !r.door)) throw new Error('job-kinds.yaml capacity.supply_answer.next needs {match, door} rows');
  return { windowMin: n('window_min'), samplesMin: n('samples_min'), samplesFew: n('samples_few'), closedAfter: n('provider_closed_after'), denyMaxAgeMin: n('deny_max_age_min'), askMaxAgeMin: n('ask_max_age_min'), next };
}

type Worker = Pick<SpotWorker, 'host' | 'provider' | 'market' | 'state' | 'launchedAt'> & Partial<Pick<SpotWorker, 'fixed' | 'readyAt' | 'onboardedAt' | 'why' | 'deskRequestIds'>>;
export interface SupplyInput {
  readonly workers: readonly Worker[];
  /** The newest refusal to launch, and the newest launch. */
  readonly deny: { readonly at: string; readonly why: string } | null; readonly lastLaunchAt: string | null;
  readonly nowMs: number; readonly policy: SupplyPolicy;
}
export interface ReadyTimes { readonly median_s: number | null; readonly p90_s: number | null; readonly samples: number; readonly few: boolean; readonly seconds: readonly number[]; readonly ok: number; readonly launched: number; readonly closed: readonly { readonly provider: string; readonly failed: number; readonly why: string }[] }

const MAKING = new Set(['launching', 'joining', 'onboarding']);
const spot = (w: Worker) => w.market === 'spot' && !w.fixed;
const usable = (w: Worker) => !!(w.onboardedAt || w.readyAt);
/** Nearest-rank percentile of an ascending list. */
const rank = (xs: readonly number[], p: number) => xs[Math.max(0, Math.ceil(xs.length * p) - 1)]!;

/** What the launches of the window came to. A machine still coming up counts neither way; a server enrolled by hand is not a launch. */
export function readyTimes({ workers, nowMs, policy }: Pick<SupplyInput, 'workers' | 'nowMs' | 'policy'>): ReadyTimes {
  const done = workers.filter(w => { const t = Date.parse(w.launchedAt); return spot(w) && nowMs - t >= 0 && nowMs - t <= policy.windowMin * MIN && !(MAKING.has(w.state) && !usable(w)); });
  const closed = [...new Set(done.map(w => w.provider))].flatMap(provider => {
    const own = done.filter(w => w.provider === provider).sort((a, b) => a.launchedAt.localeCompare(b.launchedAt));
    return own.length >= policy.closedAfter && !own.some(usable) ? [{ provider, failed: own.length, why: (own.at(-1)!.why ?? 'unknown').replace(/\s+/gu, ' ').slice(0, 200) }] : [];
  });
  const seconds = done.filter(w => w.onboardedAt).map(w => Math.round((Date.parse(w.onboardedAt!) - Date.parse(w.launchedAt)) / 1000)).filter(s => s > 0).sort((a, b) => a - b);
  const p = (share: number) => seconds.length >= policy.samplesMin ? rank(seconds, share) : null;
  return { seconds, samples: seconds.length, few: seconds.length < policy.samplesFew, median_s: p(0.5), p90_s: p(0.9),   // not-policy: median and p90 by definition
    ok: done.filter(usable).length, launched: done.length, closed };
}

/** Pure: the answer for one ask. `same` = the ids of every ask of its lane that needs the same kind of host: a machine made for an earlier one
 * serves this one too. A machine made for something else is named, never promised to this ask. */
export function supplyFor(req: Pick<RequestRow, 'id' | 'lane'>, same: ReadonlySet<string>, slotsPerHost: number, i: SupplyInput): Omit<SupplyRow, 'v' | 'id' | 'at' | 'by'> {
  const { policy, nowMs: now } = i, t = readyTimes(i), enough = t.p90_s !== null;
  const rate = `${t.ok} of ${t.launched} launches became ready`;
  const mine = i.workers.filter(w => spot(w) && w.deskRequestIds?.some(id => same.has(id)));
  const took = mine.filter(w => w.state === 'ready');
  const others = i.workers.filter(w => spot(w) && MAKING.has(w.state) && !mine.includes(w)).map(w => w.host).sort();
  const coming = mine.filter(w => MAKING.has(w.state) && !t.closed.some(c => c.provider === w.provider)).sort((a, b) => a.launchedAt.localeCompare(b.launchedAt));
  const eta = (known: boolean, reason: string, stage: string | null = null): SupplyRow['eta'] => ({ known, median_s: t.median_s, p90_s: t.p90_s, samples: t.samples, few: t.few, ok: t.ok, launched: t.launched, stage, reason });
  const row = (r: Pick<SupplyRow, 'state' | 'hosts' | 'granted' | 'eta' | 'why'> & Partial<SupplyRow>) => ({ type: 'supply' as const, requestId: req.id, lane: req.lane, ...(t.closed.length ? { closed: t.closed } : {}), ...r });
  if (took.length) return row({ state: 'assigned', hosts: took.map(w => w.host), granted: took.length * slotsPerHost, eta: eta(true, 'ready now'), why: `ready: ${took.map(w => w.host).join(', ')}` });
  if (coming.length) {
    const first = coming[0]!, started = Date.parse(first.launchedAt), hosts = coming.map(w => w.host);
    // Past the p90 the slowest measured start is the new time; past that too, no number is left to give.
    const by = t.p90_s !== null ? [t.p90_s, t.seconds.at(-1)!].map(s => started + s * 1000).find(at => at > now) : undefined;
    const reason = by !== undefined ? rate : enough ? `slower than every measured start · ${rate}` : `${t.samples} measured starts, ${policy.samplesMin} needed · ${rate}`;
    return row({ state: 'building', hosts, granted: 0, ...(by !== undefined ? { etaAt: new Date(by).toISOString() } : {}), eta: eta(by !== undefined, reason, first.state), why: `being made: ${hosts.join(', ')}` });
  }
  const denied = i.deny && now - Date.parse(i.deny.at) <= policy.denyMaxAgeMin * MIN && !(i.lastLaunchAt && i.lastLaunchAt > i.deny.at) ? i.deny.why : null;
  // A closed provider is the cause only when no other one was tried or is coming.
  const tried = new Set(i.workers.filter(w => spot(w) && now - Date.parse(w.launchedAt) <= policy.windowMin * MIN).map(w => w.provider));
  const shut = tried.size > 0 && t.closed.length === tried.size ? `every provider's launches failed · ${t.closed.map(c => `${c.provider}: ${c.why}`).join(' · ')}` : null;
  const limit = [denied, shut].filter(Boolean).join(' · ') || `nothing launched for this ask yet${others.length ? ` · coming for other work: ${others.join(', ')}` : ''}`;
  return row({ state: 'blocked', hosts: [], granted: 0, limit, next: policy.next.find(n => limit.includes(n.match))?.door, eta: eta(false, `nothing is being made · ${rate}`), why: `nothing is being made: ${limit}` });
}

/** Every ask still open (a refused scale-up inside its age) whose answer changed since the last `supply` row written for it. */
export function supplyRows(rows: readonly CapRow[], slotsPerHost: number, i: SupplyInput, by = 'GUARDIAN'): SupplyRow[] {
  const at = new Date(i.nowMs).toISOString(), out: SupplyRow[] = [];
  const asks = rows.filter((r): r is RequestRow => r.type === 'request' && r.kind === 'scale-up' && i.nowMs - Date.parse(r.at) <= i.policy.askMaxAgeMin * MIN);
  const kind = (r: RequestRow) => JSON.stringify([r.lane, r.requiredHostTag ?? null, r.excludedHostTag ?? null]);
  // The rate and a closed provider are part of the answer: a person decides on them, so a change in them is a new row.
  const said = (r: Pick<SupplyRow, 'state' | 'hosts' | 'etaAt' | 'limit' | 'closed' | 'eta'>) => JSON.stringify([r.state, r.hosts, r.etaAt ?? null, r.limit ?? null, r.closed ?? [], r.eta.ok, r.eta.launched]);
  for (const req of asks) {
    const answered = rows.filter(r => r.type === 'response' && r.requestId === req.id).at(-1);
    if (answered?.type !== 'response' || answered.decision === 'approved') continue;   // unanswered, or filled by a lease
    const next = supplyFor(req, new Set(asks.filter(r => kind(r) === kind(req)).map(r => r.id)), slotsPerHost, i);
    const last = rows.filter((r): r is SupplyRow => r.type === 'supply' && r.requestId === req.id).at(-1);
    if (!last || said(last) !== said(next)) out.push({ v: 1, id: `supply-${at.replace(/[-:.TZ]/gu, '').slice(0, 14)}-${req.id}`, at, by, ...next });
  }
  return out;
}

const minutes = (s: number) => Math.max(1, Math.round(s / 60));
/** How long a start takes and how often it works, for a person. */
export function startLine(e: Pick<SupplyRow['eta'], 'median_s' | 'p90_s' | 'samples' | 'few' | 'ok' | 'launched'>, closed: SupplyRow['closed'] = []): string {
  const usual = e.median_s != null && e.p90_s != null ? `보통 ${minutes(e.median_s)}분, 늦으면 ${minutes(e.p90_s)}분(${e.samples}대 실측${e.few ? ' · 표본이 적음' : ''})` : `준비 시간 모름(실측 ${e.samples}대)`;
  return `${usual} · 띄운 ${e.launched}대 중 ${e.ok}대 성공${closed.map(c => ` · ${c.provider} ${c.failed}대 모두 실패`).join('')}`;
}
/** One line for a person. */
export function supplyLine(r: SupplyRow, now: Date): string {
  const e = r.eta, clock = r.etaAt && new Date(r.etaAt).toLocaleTimeString('sv-SE', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' });
  const start = startLine(e, r.closed);
  if (r.state === 'assigned') return `${r.lane} 준비됨 · ${r.hosts.join(', ')} · ${r.granted}자리`;
  if (r.state === 'building') return `${r.lane} 만드는 중 · ${r.hosts.join(', ')} · ${clock ? `${clock}까지(${Math.max(0, Math.ceil((Date.parse(r.etaAt!) - +now) / MIN))}분 남음)` : '언제 될지 모름'} · ${start}`;
  return `${r.lane} 못 만드는 중 · ${r.limit}${r.next ? ` · 다음 길: ${r.next}` : ''} · 시작하면 ${start}`;
}

/** The spot fleet's own files. A missing fleet file throws: no fleet is not «nothing is being made». */
export function readSupplyInput(resRoot: string, nowMs: number, policy: SupplyPolicy): SupplyInput {
  const dir = join(resRoot, 'spot-workers'), fleet = JSON.parse(readFileSync(join(dir, 'fleet.json'), 'utf8')) as { workers: Worker[] };
  const path = join(dir, 'events.jsonl');
  const events = (existsSync(path) ? readFileSync(path, 'utf8') : '').split('\n').flatMap(l => { try { return [JSON.parse(l) as { ts: string; kind: string; deny?: string; why?: string; action?: string }]; } catch { return []; } });
  const deny = events.filter(e => (e.kind === 'guard-deny' && e.action === 'launch') || e.kind === 'standing-deny').at(-1);
  return { workers: fleet.workers, nowMs, policy, lastLaunchAt: events.filter(e => e.kind === 'launch').at(-1)?.ts ?? null, deny: deny ? { at: deny.ts, why: String(deny.deny ?? deny.why ?? 'no reason recorded').slice(0, 200) } : null };
}
