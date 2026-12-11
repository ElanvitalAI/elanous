// AGENT-LINT-REFUSED-SILENT (0.4.12 P0 · OP 12-11) — a refused agent.yaml is RED before it lands and loud after.
//
// S: 12-11 13:24 #44652 added a policy key the DSP agent.yaml does not declare; it landed on a light GREEN (graphs/ = grade L0 =
//    diff-check only) and DSP's v3 body sat lint REFUSED for 3 h+ — the only trace was one deduped L0 mail, and the supervisor
//    audit still counted DSP as ticking.
// C: the lint already exists (lintSupervisor · `eln loop agent lint`) · main already carries refusals of its own (goal.yaml drift)
//    · the pregates run the always-ratchets list (light · RES · train ratchet shard) — one more test there reaches all three.
// Q: how does a PR that breaks an agent definition go RED, and how does a runtime refusal become a counted stop?
// A: (1) gate — when a changed file matches graphs/policies/agent-lint-gate.yaml gate.watch, lint every agent at head and at the
//    merge base (base graphs/ extracted beside, head code) and fail on any error the base did not have (or one naming a changed
//    file) · (2) runtime — supervisorTick raises ONE kit/incident row `agent-yaml-refused:<id>` per refused tick (merged while
//    open), resolves it on the first clean tick, and the fleet audit reads the open rows as «틱 정지».
//
// 세 얼굴: 관측 = the ratchet's lines (agent · new error) ⊕ `<stateRoot>/cases/incident.jsonl` rows ⊕ the audit's «틱 정지» count /
//          판단 근거 = graphs/policies/agent-lint-gate.yaml (watch globs · owner · severity) ⊕ lintSupervisor (parity · no live
//          overlay) / 수복과 인계 = the PR stays RED until its agent.yaml lints · a runtime refusal climbs the incident ladder
//          (owner TC → the agent's L0 → OP → 대표).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { raise as raiseIncident, readIncidents, resolve as resolveIncident, type IncidentIo } from '../../kit/incident/index.js';
import { lintSupervisor } from './supervisor.js';

export const AGENT_LINT_GATE_POLICY = resolve(import.meta.dir, '../../../graphs/policies/agent-lint-gate.yaml');

export interface AgentLintGatePolicy {
  readonly watch: readonly string[];
  readonly incidentOwner: string;
  readonly incidentSeverity: string;
}

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const GLOB = /^[A-Za-z0-9_./*-]+$/u;

/** Parse the policy text · throws on anything off (the gate fails closed; the runtime falls back to no incident). Pure. */
export function parseAgentLintGatePolicy(text: string): AgentLintGatePolicy {
  const d = parse(text) as Record<string, any> | null;
  if (!d || d.schema !== 1) throw new Error('agent-lint-gate policy: schema 1 required');
  const watch = d.gate?.watch;
  if (!Array.isArray(watch) || !watch.length || watch.some((g: unknown) => typeof g !== 'string' || !GLOB.test(g) || g.includes('..'))) throw new Error('agent-lint-gate policy: gate.watch must be a list of plain globs');
  const owner = typeof d.runtime?.incident_owner === 'string' ? d.runtime.incident_owner.trim().toUpperCase() : '';
  const severity = typeof d.runtime?.incident_severity === 'string' ? d.runtime.incident_severity.trim() : '';
  if (!SEAT.test(owner)) throw new Error('agent-lint-gate policy: runtime.incident_owner must be a seat');
  if (!severity) throw new Error('agent-lint-gate policy: runtime.incident_severity required');
  return { watch: watch as string[], incidentOwner: owner, incidentSeverity: severity };
}

export const loadAgentLintGatePolicy = (path = AGENT_LINT_GATE_POLICY): AgentLintGatePolicy => parseAgentLintGatePolicy(readFileSync(path, 'utf8'));

/** `*` matches inside one path segment. Pure. */
export function globMatch(glob: string, file: string): boolean {
  const re = new RegExp(`^${glob.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')).join('[^/]*')}$`, 'u');
  return re.test(file);
}
export const watchedFiles = (files: readonly string[], p: Pick<AgentLintGatePolicy, 'watch'>): string[] => files.filter(f => p.watch.some(g => globMatch(g, f)));

export interface AgentLintRow { readonly id: string; readonly ok: boolean; readonly errors: readonly string[] }

/** Lint every `<root>/<id>/agent.yaml` as shipped (goal.yaml parity on · the live overlay off). Error text is made root-free so a
 *  base copy elsewhere compares equal. */
export function lintAllAgents(root: string): AgentLintRow[] {
  if (!existsSync(root)) return [];
  const roots = [root, (() => { try { return realpathSync(root); } catch { return root; } })()];
  const norm = (e: string) => roots.reduce((s, r) => s.split(r).join('graphs/loop-agents'), e);
  return readdirSync(root).filter(n => existsSync(join(root, n, 'agent.yaml'))).sort().map(id => {
    const r = lintSupervisor(id, root, { parity: true, overlayPath: false });
    return { id, ok: r.ok, errors: r.errors.map(norm) };
  });
}

export interface NewRefusal { readonly id: string; readonly errors: readonly string[] }

/** The refusals this change adds: per agent REFUSED at head, the errors the base did not have ⊕ errors that name a changed file
 *  (a policy file read by repo path is the same on both sides of the comparison — its name in the error is the tell). Pure. */
export function newRefusals(head: readonly AgentLintRow[], base: readonly AgentLintRow[], changed: readonly string[] = []): NewRefusal[] {
  const prior = new Map(base.map(r => [r.id, new Set(r.errors)] as const));
  const out: NewRefusal[] = [];
  for (const h of head) {
    if (h.ok) continue;
    const had = prior.get(h.id) ?? new Set<string>();
    const fresh = h.errors.filter(e => !had.has(e) || changed.some(f => e.includes(f)));
    if (fresh.length || (!h.errors.length && !prior.has(h.id))) out.push({ id: h.id, errors: fresh.length ? fresh : ['agent.yaml refused'] });
  }
  return out;
}

export interface AgentLintGateOptions {
  readonly cwd?: string;
  /** base ref (default RATCHET_BASE_REF · ELANOUS_GATE_BASE_SHA · origin/main) — the merge base with HEAD is judged against. */
  readonly base?: string;
  readonly log?: (line: string) => void;
  readonly policyPath?: string;
}

/** The gate (the ratchet calls it on the checkout): 0 = pass · 1 = a new refusal. No merge base → says so and passes. */
export function runAgentLintGate(o: AgentLintGateOptions = {}): number {
  const cwd = o.cwd ?? resolve(import.meta.dir, '../../..');
  const log = o.log ?? ((m: string) => console.log(m));
  const git = (...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  const policy = loadAgentLintGatePolicy(o.policyPath ?? join(cwd, 'graphs', 'policies', 'agent-lint-gate.yaml'));
  const ref = o.base ?? process.env.RATCHET_BASE_REF ?? process.env.ELANOUS_GATE_BASE_SHA ?? 'origin/main';
  let base: string;
  try {
    const main = git('rev-parse', '--verify', '--end-of-options', `${ref === 'origin/main' ? 'refs/remotes/origin/main' : ref}^{commit}`).trim();
    base = git('merge-base', main, 'HEAD').trim();
  } catch { log('agent-lint-refused: no merge base reachable — nothing to judge (pass)'); return 0; }
  // committed ⊕ working-tree changes (a dev tree judges what it is about to push)
  const changed = [...new Set(git('diff', '--name-only', base).split('\n').map(s => s.trim()).filter(Boolean))];
  const watched = watchedFiles(changed, policy);
  if (!watched.length) { log(`agent-lint-refused: ok (no agent.yaml / policy change since ${base.slice(0, 10)})`); return 0; }
  const head = lintAllAgents(join(cwd, 'graphs', 'loop-agents'));
  if (head.every(r => r.ok)) { log(`agent-lint-refused: ok (${head.length} agents lint clean · ${watched.length} watched file(s) changed)`); return 0; }
  const tmp = mkdtempSync(join(tmpdir(), 'agent-lint-base-'));
  let baseRows: AgentLintRow[];
  try {
    const has = (path: string) => { try { git('cat-file', '-e', `${base}:${path}`); return true; } catch { return false; } };
    const paths = ['graphs/loop-agents', 'graphs/triggers'].filter(has);
    const tar = paths.length ? execFileSync('git', ['archive', base, '--', ...paths], { cwd, maxBuffer: 256 * 1024 * 1024 }) : null;
    if (tar) execFileSync('tar', ['-x', '-C', tmp], { input: tar });
    baseRows = lintAllAgents(join(tmp, 'graphs', 'loop-agents'));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  const fresh = newRefusals(head, baseRows, watched);
  if (!fresh.length) { log(`agent-lint-refused: ok (refused at head ${head.filter(r => !r.ok).map(r => r.id).join(',')} — same as the merge base ${base.slice(0, 10)})`); return 0; }
  log(`agent-lint-refused: ${fresh.length} agent(s) newly REFUSED by this change — fix agent.yaml (eln loop agent lint <id> · gen <id>):`);
  for (const f of fresh) for (const e of f.errors.slice(0, 6)) log(`  ${f.id}: ${e.slice(0, 240)}`);
  return 1;
}

// ── runtime: a refused tick is an incident row and a counted stop ───────────────────────────────────────────────────
export const lintRefusedKey = (id: string): string => `agent-yaml-refused:${id}`;

/** Raise (or merge into) the agent's open refusal incident. Fail-soft: no port / no policy / a ledger error = nothing. */
export function raiseLintRefused(io: IncidentIo | undefined, a: { id: string; address: string; name: string; supervisor: string }, errors: readonly string[], now: Date, policy?: AgentLintGatePolicy): string {
  if (!io) return 'no-port';
  try {
    const p = policy ?? loadAgentLintGatePolicy();
    return raiseIncident(io, {
      key: lintRefusedKey(a.id), owner: p.incidentOwner, coordinator: a.supervisor, severity: p.incidentSeverity, by: a.address, actionRequired: true,
      detail: `${a.name}: agent.yaml lint REFUSED — 선언한 몸이 돌지 않는다(틱 정지) · 오류 ${errors.length}: ${errors.slice(0, 3).join(' · ').slice(0, 300)} · 확인: eln loop agent lint ${a.id}`,
      refs: [`loop:${a.id}`],
    }, now).outcome;
  } catch { return 'refused'; }
}

/** The first clean tick closes the open refusal incident (cheap read first — no lock when there is nothing open). */
export function resolveLintRefused(io: IncidentIo | undefined, a: { id: string; address: string }, now: Date): boolean {
  if (!io) return false;
  try {
    const key = lintRefusedKey(a.id);
    if (!readIncidents(io).some(i => i.key === key && i.state !== 'resolved')) return false;
    return resolveIncident(io, key, { by: a.address, why: 'agent.yaml lints clean again — the declared body runs' }, now) !== null;
  } catch { return false; }
}

/** Open refusal incidents by agent id (the fleet audit's «틱 정지» input). */
export function openLintRefusals(io: Pick<IncidentIo, 'stateRoot' | 'policy' | 'domain'>): Map<string, { since: string; detail: string }> {
  const out = new Map<string, { since: string; detail: string }>();
  try {
    for (const i of readIncidents(io)) {
      if (i.state === 'resolved' || !i.key.startsWith('agent-yaml-refused:')) continue;
      out.set(i.key.slice('agent-yaml-refused:'.length), { since: i.detectedAt, detail: i.meta.detail });
    }
  } catch { /* unreadable ledger = nothing known */ }
  return out;
}
