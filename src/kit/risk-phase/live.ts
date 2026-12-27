// RISK-PHASE-PROTOCOL — the live IO of kit/risk-phase: the policy file, the ledger ({stateRoot}/risk-phase/ledger.jsonl), the phase
// folder, the KPI-drop incident port (kit/incident), the throughput verdicts (kit/op-phase), the sources (installed CLI · read-only),
// the mail (COS → coordinators / OP · kit/op-phase liveOpMail), the GATE-DESK job (risk-dryrun) and its observe-only executor.
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { dryrunResult, guardShim, judgeStage, parseRiskPolicy, riskTick, type DryrunResult, type IncidentView, type JobView, type PhaseState, type RiskPolicy, type RiskPorts, type RiskRow, type Snapshot, type SourceSpec, type TickOut } from './index.js';
import { planRiskReportAnswer, RISK_REPORT_OWN_ADDRESS } from './respond.js';

export const repoRoot = (): string => resolve(import.meta.dir, '../../..');
export const riskPolicyPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'risk-phase.yaml');
export const riskRoot = (stateRoot = elanousStateRoot()): string => join(stateRoot, 'risk-phase');
export const riskLedgerPath = (stateRoot = elanousStateRoot()): string => join(riskRoot(stateRoot), 'ledger.jsonl');

export function liveRiskPolicy(path = riskPolicyPath()): RiskPolicy { return parseRiskPolicy(parseYaml(readFileSync(path, 'utf8'))); }

export function readRiskRows(stateRoot: string): RiskRow[] {
  const p = riskLedgerPath(stateRoot);
  if (!existsSync(p)) return [];
  const out: RiskRow[] = [];
  for (const l of readFileSync(p, 'utf8').split('\n')) { if (!l.trim()) continue; try { const r = JSON.parse(l) as RiskRow; if (r && r.v === 1 && typeof r.type === 'string') out.push(r); } catch { /* torn line */ } }
  return out;
}
export function appendRiskRow(stateRoot: string, row: RiskRow): void {
  mkdirSync(riskRoot(stateRoot), { recursive: true });
  appendFileSync(riskLedgerPath(stateRoot), `${JSON.stringify(row)}\n`);
}

const run = (argv: readonly string[], timeoutSec: number, stateRoot: string, env?: NodeJS.ProcessEnv): { ok: boolean; out: string; error: string | null } => {
  try {
    const r = spawnElanousSync(argv, { stateDir: stateRoot, encoding: 'utf8', timeout: timeoutSec * 1000, maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : {}) }); // not-policy: ms per s · output cap
    const out = String(r.stdout ?? '');
    if (r.error) return { ok: false, out, error: String(r.error.message ?? r.error).slice(0, 200) };
    if (r.status !== 0) return { ok: false, out, error: `exit ${r.status ?? 'signal'} ${String(r.stderr ?? '').trim().slice(-160)}` };
    return { ok: true, out, error: null };
  } catch (e) { return { ok: false, out: '', error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }; }
};

export interface LivePortsOpts {
  readonly policy?: RiskPolicy;
  readonly runSource?: RiskPorts['runSource'];
  readonly mail?: RiskPorts['mail'];
  readonly submitDryrun?: RiskPorts['submitDryrun'];
  readonly readJob?: RiskPorts['readJob'];
  readonly verdicts?: RiskPorts['verdicts'];
  readonly targets?: RiskPorts['targets'];
}

/** The live ports on one state root (the sim world passes its universe root and overrides the slow / external ones). */
export function liveRiskPorts(stateRoot: string, o: LivePortsOpts = {}): RiskPorts {
  const policy = o.policy ?? liveRiskPolicy();
  let respondentAddresses: Map<string, readonly string[]> | undefined;
  const respondentName = (ms: typeof import('../../msg/msg-store.js'), address: string): string => {
    if (!respondentAddresses) {
      const index = new Map<string, string[]>();
      for (const respondent of policy.report.respondents) {
        const canonical = ms.canonicalMessageAddress(respondent);
        const matches = index.get(canonical);
        if (matches) matches.push(respondent);
        else index.set(canonical, [respondent]);
      }
      respondentAddresses = index;
    }
    const matches = respondentAddresses.get(address);
    return matches?.length === 1 ? matches[0]! : '';
  };
  return {
    policy,
    rows: () => readRiskRows(stateRoot),
    append: (row) => appendRiskRow(stateRoot, row),
    incidents: (): IncidentView[] => {
      const inc = require('../incident/index.js') as typeof import('../incident/index.js');
      const { policy: ip } = inc.loadIncidentPolicy();
      if (!ip) return [];
      return inc.readIncidents({ stateRoot, policy: ip }).map(i => ({ key: i.key, state: i.state, detectedAt: i.detectedAt }));
    },
    verdicts: o.verdicts ?? (() => [...(require('../op-phase/live.js') as typeof import('../op-phase/live.js')).verdictsNow(stateRoot, Date.now())]),
    targets: o.targets ?? (() => { const l = require('../op-phase/live.js') as typeof import('../op-phase/live.js'); return l.liveTargetsInForce(l.standingTargets(), stateRoot); }),
    runSource: o.runSource ?? ((s: SourceSpec) => run(s.argv, s.timeoutSec, stateRoot)),
    write: (phase, name, text) => { const dir = join(riskRoot(stateRoot), phase); mkdirSync(dir, { recursive: true }); const p = join(dir, name); writeFileSync(p, text); return p; },
    mail: o.mail ?? ((m) => (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).liveOpMail(stateRoot, policy.owner)(m)),
    replies: (ids) => {
      try {
        const ms = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const db = join(stateRoot, 'msg', 'messages.db');
        if (!existsSync(db)) return [];
        const store = ms.openMsgStoreReadOnly(db);
        try { return ids.flatMap(id => store.listReplies(id).map(m => {
          // Mail stores canonical addresses; the risk ledger keeps the policy's respondent names.
          return { from: respondentName(ms, m.from), body: m.body, mailId: m.id, at: m.createdAt };
        })); }
        finally { try { (store as { close(): void }).close(); } catch { /* closed */ } }
      } catch { return []; }
    },
    submitDryrun: o.submitDryrun ?? ((params) => {
      try {
        const gd = require('../gate-desk/index.js') as typeof import('../gate-desk/index.js');
        const gl = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
        const r = gd.submit(gl.liveDeskStore(stateRoot), gl.loadJobKinds(), { kind: policy.dryrun.jobKind, by: policy.owner, params }, Date.now());
        return { key: r.job.key };
      } catch (e) { return { error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }; }
    }),
    readJob: o.readJob ?? ((key): JobView | null => {
      try {
        const gl = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
        const job = gl.liveDeskStore(stateRoot).read(key);
        if (!job) return null;
        let result: DryrunResult | null = null;
        const rp = job.result?.receiptPath;
        if (rp && existsSync(rp)) { try { result = (JSON.parse(readFileSync(rp, 'utf8')) as { result?: DryrunResult }).result ?? null; } catch { result = null; } }
        return { status: job.status, result, why: job.result?.why ?? null };
      } catch { return null; }
    }),
    snapshotOf: (p: PhaseState): Snapshot | null => { try { return p.snapshot ? JSON.parse(readFileSync(p.snapshot.json, 'utf8')) as Snapshot : null; } catch { return null; } },
  };
}

/** One COS tick on the live state root. */
export function liveRiskTick(stateRoot = elanousStateRoot(), now = new Date(), o: LivePortsOpts = {}): TickOut { return riskTick(liveRiskPorts(stateRoot, o), now); }

/** `eln risk report <phase>` — one structured answer (first one per seat counts · the tick reads it). */
export function recordReport(stateRoot: string, phase: string, from: string, f: { kpi: string; blocked: string; decision: string }, now = new Date()): string {
  const policy = liveRiskPolicy();
  if (!policy.report.respondents.includes(from)) throw new Error(`${from} is not a respondent (${policy.report.respondents.join(',')})`);
  const rows = readRiskRows(stateRoot);
  if (!rows.some(r => r.type === 'open' && r.phase === phase)) throw new Error(`no risk phase ${phase}`);
  if (rows.some(r => r.type === 'report' && r.phase === phase && r.from === from)) return `이미 답함 ${from} (${phase}) — 첫 답만 셈`;
  appendRiskRow(stateRoot, { v: 1, type: 'report', phase, at: now.toISOString(), by: from, from, kpi: f.kpi, blocked: f.blocked, decision: f.decision, via: 'cli' });
  return `보고 받음 ${from} (${phase})`;
}

/** RISK-REPORT-RESPONDERS — the shared v3 kind `risk-report.respond`'s live effect: one agentId (graphs/loop-agents/<id>)
 *  → its own risk-phase respondent address (RISK_REPORT_OWN_ADDRESS — not always the same as identity.address, see
 *  respond.ts) → if this phase owes it an unanswered report, close it through the SAME door `eln risk report` uses
 *  (recordReport), well inside the deadline. Never throws (fail-open — a seat's own tick must not stall on this). */
export function liveRiskReportRespond(stateRoot: string, agentId: string, now = new Date(), o: { kpiLine?: string | null; openHandNote?: string | null } = {}): { acted: boolean; line: string } {
  const ownAddress = RISK_REPORT_OWN_ADDRESS[agentId];
  if (!ownAddress) return { acted: false, line: `${agentId}: no risk-report respondent address configured` };
  try {
    const policy = liveRiskPolicy();
    const rows = readRiskRows(stateRoot);
    const plan = planRiskReportAnswer({ policy, rows, ownAddress, kpiLine: o.kpiLine ?? null, openHandNote: o.openHandNote ?? null });
    if (!plan.act || !plan.phase) return { acted: false, line: plan.why };
    const line = recordReport(stateRoot, plan.phase, ownAddress, { kpi: plan.kpi, blocked: plan.blocked, decision: plan.decision }, now);
    return { acted: true, line };
  } catch (e) { return { acted: false, line: `risk-report.respond: ${e instanceof Error ? e.message : String(e)}` }; }
}

// ── the dry-run job body (GATE-DESK kind risk-dryrun · kit/gate-desk/live runJobOnce) ─────────────────────────────────────

const which = (tool: string): string | null => { try { return Bun.which(tool); } catch { return null; } };

/** Run the policy's stages once with the settings in force, inside the observe-only guard. Returns the result (the desk writes it
 *  into the receipt). `runStage` is injectable (the sim world · the unit test). */
export function runDryrunStages(stateRoot: string, o: { policy?: RiskPolicy; runStage?: (argv: readonly string[], timeoutSec: number, env: NodeJS.ProcessEnv) => { ok: boolean; out: string; error?: string | null }; deadlineMs?: number } = {}): DryrunResult {
  const policy = o.policy ?? liveRiskPolicy();
  const shim = mkdtempSync(join(tmpdir(), 'risk-dryrun-'));
  const refusedFile = join(shim, 'refused.log');
  try {
    for (const tool of ['git', 'gh'] as const) {
      const real = which(tool);
      if (!real) continue;
      const p = join(shim, tool); writeFileSync(p, guardShim(tool, real)); chmodSync(p, 0o755);
    }
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${shim}:${process.env.PATH ?? ''}`, RISK_DRYRUN_REFUSED: refusedFile, ELANOUS_TRACK: policy.dryrunBy };
    const stages = policy.dryrun.stages.map(s => {
      const left = o.deadlineMs !== undefined ? Math.max(1, Math.floor((o.deadlineMs - Date.now()) / 1000)) : s.timeoutSec;
      const r = (o.runStage ?? ((argv, t, e) => run(argv, t, stateRoot, e)))(s.argv, Math.min(s.timeoutSec, left), env);
      return judgeStage(s, r);
    });
    const refused = existsSync(refusedFile) ? readFileSync(refusedFile, 'utf8').split('\n').filter(Boolean) : [];
    return dryrunResult(stages, refused);
  } finally { rmSync(shim, { recursive: true, force: true }); }
}
