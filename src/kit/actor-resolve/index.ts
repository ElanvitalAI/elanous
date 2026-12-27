// kit/actor-resolve — ACTOR-RESOLVE slice 1 (내부 문서 `ELAN-V2` ② · graphs/policies/actor-resolve.yaml · seat-state design
// ELAN-SWARM-GENESIS layer 1 «역할 찾기»). Owner of the cell = TC; slice 1 built by OP as stand-in.
//
// S: a prescription or a task force asks «who does role R for goal G» — today the answer is a liaison-map literal, and a role with no
//    fitting elan silently falls to OP.
// C: no elan declares what it can do (verbs × domains × doors it may use × KPIs it can move), so nothing can rank or notice a gap.
// Q: one declaration (agent.yaml `capabilities:`) ⊕ one shared resolver — ranked by fit · load · health — and a gap that is written
//    down instead of swallowed?
// A: this kit. `parseCapabilities` validates the block (the agent.yaml lint calls it) · `loadElanCaps` reads every agent.yaml
//    (undeclared elans are reported, never crashed) · `resolveActor` ranks candidates (requested doors are a hard constraint — no
//    action outside an elan's doors; down = excluded; unmeasured health/load is not green) · no candidate → `genesisRequestRow`, one
//    role-gap row on the signal ledger (the «pheromone» · signal-receptors.yaml `ledger`) per role·goal·day, routed to GENESIS ⊕ cc.
//    No per-agent code: an elan joins by declaring capabilities in its YAML.
//
// 세 얼굴: 관측 = `bun src/kit/actor-resolve/index.ts resolve --role R --goal G [--kpi k] [--verb v] [--domain d] [--door x] --json`
//   ⊕ role-gap rows on the signal ledger / 판단 근거 = actor-resolve.yaml weights ⊕ each elan's capabilities / 수복과 인계 = no
//   candidate → role-gap row → GENESIS (cc OP until the genesis elan exists).
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { withFileLockSync } from '../../storage/file-lock.js';
import type { SignalRow } from '../signal-receptors/index.js';   // type only — the agent.yaml lint imports this kit

const REPO = resolve(import.meta.dir, '../../..');
export const ACTOR_RESOLVE_POLICY_PATH = join(REPO, 'graphs/policies/actor-resolve.yaml');

// ── policy ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Dim = 'kpis' | 'verbs' | 'domains';
export interface ActorResolvePolicy {
  readonly agentsRoot: string; readonly ledger: string;
  readonly fitMin: number; readonly fitWeights: Readonly<Record<Dim, number>>;
  readonly scoreWeights: { readonly fit: number; readonly slack: number; readonly health: number };
  readonly health: { readonly ok: number; readonly stale: number; readonly unmeasured: number };
  readonly loadUnmeasured: number;
  readonly genesis: { readonly route: string; readonly cc: readonly string[]; readonly topic: string; readonly severity: SignalRow['severity'] };
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, f: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`actor-resolve.yaml ${f}: number ≥ 0 required`); return v; };
const str = (v: unknown, f: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`actor-resolve.yaml ${f}: required`); return v.trim(); };

/** `ledger` = the signal ledger path relative to the state root, read from the signal policy (one source). */
export function parseActorResolvePolicy(raw: unknown, ledger: string): ActorResolvePolicy {
  if (!isObj(raw) || raw.schema !== 'actor-resolve/1') throw new Error('actor-resolve.yaml: schema actor-resolve/1 required');
  const fit = isObj(raw.fit) ? raw.fit : {}; const fw = isObj(fit.weights) ? fit.weights : {};
  const sc = isObj(raw.score) && isObj(raw.score.weights) ? raw.score.weights : {};
  const h = isObj(raw.health) ? raw.health : {}; const l = isObj(raw.load) ? raw.load : {}; const g = isObj(raw.genesis) ? raw.genesis : {};
  const sev = str(g.severity, 'genesis.severity');
  if (!['high', 'low', 'info', 'warn'].includes(sev)) throw new Error('actor-resolve.yaml genesis.severity: high|low|info|warn');
  return {
    agentsRoot: str(raw.agents_root, 'agents_root'), ledger: str(ledger, 'signal ledger'),
    fitMin: num(fit.min, 'fit.min'), fitWeights: { kpis: num(fw.kpis, 'fit.weights.kpis'), verbs: num(fw.verbs, 'fit.weights.verbs'), domains: num(fw.domains, 'fit.weights.domains') },
    scoreWeights: { fit: num(sc.fit, 'score.weights.fit'), slack: num(sc.slack, 'score.weights.slack'), health: num(sc.health, 'score.weights.health') },
    health: { ok: num(h.ok, 'health.ok'), stale: num(h.stale, 'health.stale'), unmeasured: num(h.unmeasured, 'health.unmeasured') },
    loadUnmeasured: num(l.unmeasured, 'load.unmeasured'),
    genesis: { route: str(g.route, 'genesis.route'), cc: Array.isArray(g.cc) ? g.cc.map(String) : [], topic: str(g.topic, 'genesis.topic'), severity: sev as SignalRow['severity'] },
  };
}
export function loadActorResolvePolicy(path = ACTOR_RESOLVE_POLICY_PATH): ActorResolvePolicy {
  const raw = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const sig = parseYaml(readFileSync(join(REPO, str(raw?.signal_policy, 'signal_policy')), 'utf8')) as { ledger?: unknown };
  return parseActorResolvePolicy(raw, String(sig?.ledger ?? ''));
}

// ── capabilities (agent.yaml) ──────────────────────────────────────────────────────────────────────────────────────────
export interface Capability { readonly verbs: readonly string[]; readonly domains: readonly string[]; readonly doors: readonly string[]; readonly kpis: readonly string[] }
const FIELDS = ['verbs', 'domains', 'doors', 'kpis'] as const;
const TOKEN = /^[A-Za-z0-9][\w.:/-]*$/u;

/** Validate one `capabilities:` block — a list of { verbs · domains · doors · kpis }, each a non-empty list of tokens. Never throws. */
export function parseCapabilities(raw: unknown, at = 'capabilities'): { caps: Capability[]; errors: string[] } {
  const errors: string[] = []; const caps: Capability[] = [];
  if (!Array.isArray(raw) || !raw.length) return { caps, errors: [`${at}: a non-empty list of { verbs · domains · doors · kpis }`] };
  raw.forEach((c, i) => {
    if (!isObj(c)) { errors.push(`${at}[${i}]: a map`); return; }
    const before = errors.length;
    for (const k of Object.keys(c)) if (!(FIELDS as readonly string[]).includes(k)) errors.push(`${at}[${i}].${k}: unknown field (verbs · domains · doors · kpis)`);
    const out: Record<string, string[]> = {};
    for (const f of FIELDS) {
      const v = c[f];
      if (!Array.isArray(v) || !v.length) { errors.push(`${at}[${i}].${f}: at least one`); out[f] = []; continue; }
      const bad = v.filter(x => typeof x !== 'string' || !TOKEN.test(x));
      if (bad.length) errors.push(`${at}[${i}].${f}: tokens only (${bad.map(String).join(' · ')})`);
      out[f] = v.filter((x): x is string => typeof x === 'string' && TOKEN.test(x));
    }
    if (errors.length === before) caps.push(out as unknown as Capability);
  });
  return { caps, errors };
}

export interface ElanCaps { readonly id: string; readonly address: string; readonly file: string; readonly capabilities: readonly Capability[] }
/** Every `<root>/<id>/agent.yaml` (folders starting with `_` are templates/organs) · no block = undeclared (reported, not crashed). */
export function loadElanCaps(root = join(REPO, loadActorResolvePolicy().agentsRoot)): { elans: ElanCaps[]; undeclared: string[]; errors: string[] } {
  const elans: ElanCaps[] = []; const undeclared: string[] = []; const errors: string[] = [];
  for (const d of readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('_')).map(e => e.name).sort()) {
    const file = join(root, d, 'agent.yaml');
    if (!existsSync(file)) continue;
    let j: Record<string, unknown>;
    try { j = parseYaml(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch (e) { errors.push(`${d}: ${(e as Error).message.split('\n')[0]}`); continue; }
    const ident = isObj(j?.identity) ? j.identity : {};
    const id = String(ident.id ?? d); const address = String(ident.address ?? id).trim();
    if (j?.capabilities === undefined) { undeclared.push(address); continue; }
    const { caps, errors: e } = parseCapabilities(j.capabilities, `${d}.capabilities`);
    errors.push(...e);
    if (caps.length) elans.push({ id, address, file, capabilities: caps });
  }
  return { elans, undeclared, errors };
}

// ── resolve ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface RoleQuery {
  readonly role: string; readonly goal: string;
  readonly kpis?: readonly string[]; readonly verbs?: readonly string[]; readonly domains?: readonly string[];
  /** hard constraint — the elan must own every one of these doors */
  readonly doors?: readonly string[];
}
/** null = unmeasured (never green). load = 0..1 (busy share). */
export interface Vital { readonly health: 'ok' | 'stale' | 'down' | null; readonly load: number | null }
export interface Candidate {
  readonly address: string; readonly id: string; readonly fit: number; readonly load: number; readonly health: Vital['health']; readonly score: number;
  readonly matched: Readonly<Record<Dim, readonly string[]>>;
}
export interface Gap { readonly reason: 'no-capability' | 'all-down'; readonly nearest: { readonly address: string; readonly fit: number } | null }
export interface Resolution { readonly query: RoleQuery; readonly candidates: readonly Candidate[]; readonly gap: Gap | null; readonly excluded: readonly string[] }

const r3 = (n: number): number => Math.round(n * 1000) / 1000;
/** Best single capability entry: weighted share of the requested items it covers (dims not asked are left out) · doors all-or-nothing. */
function fitOf(q: RoleQuery, e: ElanCaps, p: ActorResolvePolicy): { fit: number; matched: Record<Dim, string[]> } {
  let best = { fit: 0, matched: { kpis: [], verbs: [], domains: [] } as Record<Dim, string[]> };
  for (const c of e.capabilities) {
    if ((q.doors ?? []).some(d => !c.doors.includes(d))) continue;
    let w = 0; let got = 0; const matched = { kpis: [], verbs: [], domains: [] } as Record<Dim, string[]>;
    for (const dim of ['kpis', 'verbs', 'domains'] as const) {
      const want = q[dim] ?? []; if (!want.length) continue;
      matched[dim] = want.filter(x => c[dim].includes(x));
      w += p.fitWeights[dim]; got += p.fitWeights[dim] * (matched[dim].length / want.length);
    }
    const fit = w > 0 ? got / w : (q.doors?.length ? 1 : 0);
    if (fit > best.fit) best = { fit, matched };
  }
  return best;
}

/** Rank who can do role R for goal G · no candidate → gap (the caller writes the genesis request). */
export function resolveActor(q: RoleQuery, elans: readonly ElanCaps[], vital: (address: string) => Vital, p: ActorResolvePolicy): Resolution {
  if (!q.role.trim() || !q.goal.trim()) throw new Error('actor-resolve: role and goal required');
  const cands: Candidate[] = []; const excluded: string[] = []; let nearest: Gap['nearest'] = null;
  for (const e of elans) {
    const { fit, matched } = fitOf(q, e, p);
    if (!nearest || fit > nearest.fit) nearest = { address: e.address, fit: r3(fit) };
    if (fit < p.fitMin) continue;
    const v = vital(e.address);
    if (v.health === 'down') { excluded.push(e.address); continue; }
    const load = v.load === null || !Number.isFinite(v.load) ? p.loadUnmeasured : Math.min(1, Math.max(0, v.load));
    const h = v.health === 'ok' ? p.health.ok : v.health === 'stale' ? p.health.stale : p.health.unmeasured;
    const s = p.scoreWeights;
    cands.push({ address: e.address, id: e.id, fit: r3(fit), load, health: v.health, matched, score: r3(s.fit * fit + s.slack * (1 - load) + s.health * h) });
  }
  cands.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));
  const gap: Gap | null = cands.length ? null : { reason: excluded.length ? 'all-down' : 'no-capability', nearest: nearest && nearest.fit > 0 ? nearest : null };
  return { query: q, candidates: cands, gap, excluded };
}

// ── genesis request (the pheromone) ────────────────────────────────────────────────────────────────────────────────────
export interface GenesisRequestRow extends SignalRow { readonly request: RoleQuery & { readonly reason: Gap['reason']; readonly nearest: Gap['nearest'] } }
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9가-힣-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'x';
export function genesisRequestRow(res: Resolution, now: Date, p: ActorResolvePolicy): GenesisRequestRow {
  if (!res.gap) throw new Error('actor-resolve: no gap — nothing to request');
  const q = res.query; const g = res.gap;
  return {
    t: 'signal', key: `${p.genesis.topic}:${slug(q.role)}:${slug(q.goal)}:${now.toISOString().slice(0, 10)}`, at: now.toISOString(),
    receptor: 'actor-resolve', topic: p.genesis.topic, entity: q.role, severity: p.genesis.severity, confidence: 1, evidence_url: null, published: null,
    change: `no elan for role ${q.role} · goal ${q.goal} (${g.reason}${g.nearest ? ` · nearest ${g.nearest.address} fit ${g.nearest.fit}` : ''})`.slice(0, 300),
    routes: [...new Set([p.genesis.route, ...p.genesis.cc])],
    request: { ...q, reason: g.reason, nearest: g.nearest },
  };
}
/** Append once per key under the ledger lock · returns false when the same role·goal·day is already on the ledger. */
export function appendGenesisRequest(stateRoot: string, row: GenesisRequestRow, p: ActorResolvePolicy): boolean {
  const path = join(stateRoot, p.ledger);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => {
    const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
    for (const line of text.split('\n')) { if (!line.includes(row.key)) continue; try { const r = JSON.parse(line) as { t?: string; key?: string }; if (r.t === 'signal' && r.key === row.key) return false; } catch { /* torn line */ } }
    appendFileSync(path, `${text && !text.endsWith('\n') ? '\n' : ''}${JSON.stringify(row)}\n`);
    return true;
  }, { breakDeadHolder: true });
}

// ── CLI (observation · read-only) ──────────────────────────────────────────────────────────────────────────────────────
if (import.meta.main) {
  const a = process.argv.slice(2);
  const many = (f: string): string[] => a.flatMap((x, i) => (x === f && a[i + 1] ? [a[i + 1]!] : []));
  const one = (f: string): string => many(f)[0] ?? '';
  if (a[0] === 'recruit') {
    const stateRoot = one('--state-root');
    if (!stateRoot) throw new Error('actor-resolve recruit: --state-root required');
    const p = loadActorResolvePolicy(); const caps = loadElanCaps(join(REPO, p.agentsRoot));
    if (caps.errors.length) throw new Error(`actor-resolve recruit: invalid declarations: ${caps.errors.join('; ')}`);
    const { recruitGoalPosts } = require('./goal-post.js') as typeof import('./goal-post.js');
    console.log(JSON.stringify(recruitGoalPosts(stateRoot, p, caps.elans, new Date(), () => ({ health: null, load: null }))));
    process.exit(0);
  }
  if (a[0] !== 'resolve') { console.error('usage: index.ts resolve --role R --goal G [--kpi k]… [--verb v]… [--domain d]… [--door x]… [--json]'); process.exit(2); }
  const p = loadActorResolvePolicy(); const caps = loadElanCaps(join(REPO, p.agentsRoot));
  const res = resolveActor({ role: one('--role'), goal: one('--goal'), kpis: many('--kpi'), verbs: many('--verb'), domains: many('--domain'), doors: many('--door') },
    caps.elans, () => ({ health: null, load: null }), p);
  const out = { ...res, undeclared: caps.undeclared, errors: caps.errors, note: 'vitals unmeasured in the CLI (read-only) — score ranks by fit' };
  if (a.includes('--json')) console.log(JSON.stringify(out, null, 2));
  else console.log(res.candidates.length ? res.candidates.map(c => `${c.address} fit ${c.fit} score ${c.score}`).join('\n') : `gap: ${res.gap?.reason} · nearest ${res.gap?.nearest?.address ?? '—'}`);
}
