// CHILD-HARNESS-PREGATE-FROM-HOST (0.4.5 P0 · fleet conductor 12-04 01:1x)
//
// S: a child harness (fleet batch capsule) on a gate VM opens its PR as draft. The landing train only sees a ready PR with a
//    same-head pregate receipt, and pregate.py dispatches by ssh — from those VMs every ssh to a gate host fails, and a run
//    from a non-git cwd ends INPUT_OR_TRANSPORT_RED (the gate-mirror push has no objects to push).
// C: the capsule had no way to gate its own PR, so its work waited for a person to run pregate from the HQ.
// A: the declared rule (graphs/policies/pregate-host-spread.yaml `capsule_self_host`) — the capsule runs pregate --light on ITS
//    OWN host (pregate.py: --host == PREGATE_SELF_HOST → local worker, no ssh) from inside its checkout, and on a PASS status
//    flips the PR ready itself. Admission stays pregate.py's (RES ledger · drain · night window): a refusal is a draft, not a guess.
// 세 얼굴: 관측 = the returned outcome line (capsule output) · 판단 근거 = the policy block ⊕ the receipt status ·
//          수복과 인계 = refusal/RED leaves the PR draft with the reason line (the land graph's no-receipt card names the fix).
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGhCliWithResultAsync } from '../git-fs/gh-cli.js';
import { hqHostOf, readHqDeclaration } from '../hq/declaration.js';
import { resourceFacts } from '../kit/resource-facts/index.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { debug } from '../debug/log.js';
import { gitAt } from '../git-fs/smart-run.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { cancel, launchKey, submit, type DeskStore, type JobKinds } from '../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../kit/gate-desk/live.js';
import { REHOME_BY, REHOME_KIND } from '../land-graph/receipt-rehome.js';

export interface CapsulePregatePolicy {
  readonly enabled: boolean;
  readonly hostEnv: readonly string[];
  readonly skipOnHq: boolean;
  readonly args: readonly string[];
  readonly timeoutMin: number;
  readonly readyStatuses: readonly string[];
}

const REPO = 'joosung80/elanous-agent';
/** The RES pregate tool — same place src/steward/space/tick.ts DEFAULT_PREGATE_TOOL names. */
export const capsulePregateTool = (home: string = homedir()): string => join(home, 'elanous-hq/seat-state/RES/tools/pregate.py');

export const capsulePregatePolicyPath = (root: string = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'pregate-host-spread.yaml');

const strList = (v: unknown, key: string): string[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && x.trim())) throw new Error(`capsule_self_host.${key} must be a list of names`);
  return v.map((x) => (x as string).trim());
};

/** Pure: the `capsule_self_host` block of pregate-host-spread.yaml. Absent block = disabled (never a guessed default). */
export function parseCapsulePregatePolicy(text: string): CapsulePregatePolicy {
  const doc = parse(text) as { capsule_self_host?: Record<string, unknown> } | null;
  const b = doc?.capsule_self_host;
  if (!b) return { enabled: false, hostEnv: [], skipOnHq: true, args: [], timeoutMin: 0, readyStatuses: [] };
  const timeoutMin = Number(b.timeout_min);
  if (!Number.isFinite(timeoutMin) || timeoutMin <= 0) throw new Error('capsule_self_host.timeout_min must be a positive number');
  return {
    enabled: b.enabled === true,
    hostEnv: strList(b.host_env, 'host_env'),
    skipOnHq: b.skip_on_hq !== false,
    args: strList(b.args, 'args'),
    timeoutMin,
    readyStatuses: strList(b.ready_statuses, 'ready_statuses'),
  };
}

export function loadCapsulePregatePolicy(path: string = capsulePregatePolicyPath()): CapsulePregatePolicy {
  return parseCapsulePregatePolicy(readFileSync(path, 'utf8'));
}

/** Pure: this capsule's host name — the first declared env var that is set, else the short hostname. */
export function capsuleSelfHost(policy: CapsulePregatePolicy, env: Readonly<Record<string, string | undefined>>, host: string): string {
  for (const k of policy.hostEnv) {
    const v = env[k]?.trim();
    if (v) return v.toLowerCase();
  }
  return (host.split('.')[0] ?? host).toLowerCase();
}

export type NewWorkHold = boolean | string | { readonly active: boolean; readonly reason?: string } | null | undefined;

export interface CapsulePregateHoldOptions {
  /** RESERVED-R2-CAPSULE-GATE-2: active host reservation hold blocks new admissions while letting admitted capsules finish. */
  readonly newWorkHold?: NewWorkHold;
  /** True when the capsule was already admitted before the hold activated. */
  readonly admitted?: boolean;
}

export type CapsulePregatePlan =
  | { readonly run: true; readonly host: string; readonly argv: readonly string[] }
  | { readonly run: false; readonly reason: string; readonly refused?: boolean };

function resolveNewWorkHoldReason(hold: NewWorkHold): string | null {
  if (!hold) return null;
  if (typeof hold === 'string') return hold.trim() || 'reserved';
  if (typeof hold === 'object') return hold.active ? hold.reason?.trim() || 'reserved' : null;
  return 'reserved';
}

function liveHostNewWorkHold(selfHost: string): string | null {
  try {
    const match = resourceFacts().hosts.find((h) => h.host.toLowerCase() === selfHost.toLowerCase());
    if (match?.health !== 'reserved') return null;
    return match.note ? `reserved (${match.note})` : 'reserved';
  } catch {
    return null;
  }
}

/** Pure: does this capsule run its own pregate, and with which argv. `hqHost` = the declared HQ (null = undeclared). */
export function planCapsulePregate(
  policy: CapsulePregatePolicy,
  selfHost: string,
  hqHost: string | null,
  pr: number,
  home: string,
  opts: CapsulePregateHoldOptions = {},
): CapsulePregatePlan {
  if (!policy.enabled) return { run: false, reason: 'capsule_self_host disabled' };
  if (policy.skipOnHq && !hqHost) return { run: false, reason: 'no HQ declared — cannot tell this host from the HQ' };
  if (policy.skipOnHq && hqHost && hqHost.toLowerCase() === selfHost) return { run: false, reason: `${selfHost} is the HQ — no local pregate here` };
  if (!opts.admitted) {
    const holdReason = resolveNewWorkHoldReason(opts.newWorkHold);
    if (holdReason) return { run: false, refused: true, reason: `newWorkHold active on ${selfHost}: ${holdReason}` };
  }
  if (!Number.isInteger(pr) || pr <= 0) return { run: false, reason: 'no PR for this capsule head' };
  return { run: true, host: selfHost, argv: ['python3', capsulePregateTool(home), String(pr), '--host', selfHost, ...policy.args] };
}

/** Pure: the last JSON status line of a pregate run (its final receipt summary). */
export function pregateStatus(stdout: string): string | null {
  const lines = stdout.split('\n').filter((l) => l.trim().startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const s = (JSON.parse(lines[i]!) as { status?: unknown }).status;
      if (typeof s === 'string') return s;
    } catch { /* not JSON — older line */ }
  }
  return null;
}

export interface CapsulePregatePorts {
  /** true when `cwd` is inside a git work tree. */
  isGitCheckout(cwd: string): boolean;
  /** Run the pregate argv with cwd and the COMPLETE env; exit code null = did not finish (timeout · spawn failure). */
  run(argv: readonly string[], cwd: string, env: Readonly<Record<string, string>>, timeoutMs: number): Promise<{ code: number | null; stdout: string }>;
  /** `gh pr ready <pr>` through the gh door — true on success. */
  ready(pr: number): Promise<boolean>;
}

export type CapsulePregateOutcome =
  | { readonly state: 'ready'; readonly host: string; readonly status: string; readonly line: string }
  | { readonly state: 'draft'; readonly host: string | null; readonly status: string | null; readonly line: string }
  | { readonly state: 'skipped'; readonly line: string };

export interface CapsulePregateInput extends CapsulePregateHoldOptions {
  readonly pr: number;
  /** The capsule checkout — the cwd pregate runs from. */
  readonly checkout: string;
  readonly policy: CapsulePregatePolicy;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly hostname: string;
  readonly hqHost: string | null;
  readonly home: string;
}

/** After the capsule's PR opened: pregate --light on this host from its checkout · PASS → ready · anything else → stays draft. */
export async function runCapsulePregate(input: CapsulePregateInput, ports: CapsulePregatePorts): Promise<CapsulePregateOutcome> {
  const self = capsuleSelfHost(input.policy, input.env, input.hostname);
  const plan = planCapsulePregate(input.policy, self, input.hqHost, input.pr, input.home, {
    newWorkHold: input.newWorkHold,
    admitted: input.admitted,
  });
  if (!plan.run) {
    if (plan.refused) {
      return {
        state: 'draft',
        host: self,
        status: null,
        line: `capsule pregate refused: ${plan.reason} · #${input.pr} stays draft`,
      };
    }
    return { state: 'skipped', line: `capsule pregate skipped: ${plan.reason}` };
  }
  if (!ports.isGitCheckout(input.checkout)) {
    return { state: 'draft', host: self, status: null, line: `capsule pregate refused: ${input.checkout} is not a git checkout — run from inside the PR checkout (the head object is pushed from it) · #${input.pr} stays draft` };
  }
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.env)) if (typeof v === 'string') env[k] = v;
  // one ready owner: this capsule (pregate's own auto-ready is off for this run) · pregate runs the worker locally on PREGATE_SELF_HOST
  env.PREGATE_SELF_HOST = self;
  env.PREGATE_NO_AUTO_READY = '1';
  const r = await ports.run(plan.argv, input.checkout, env, input.policy.timeoutMin * 60_000);
  const status = pregateStatus(r.stdout);
  if (r.code !== 0 || !status || !input.policy.readyStatuses.includes(status)) {
    return { state: 'draft', host: self, status, line: `capsule pregate on ${self}: ${status ?? 'no status'} (exit ${r.code ?? 'none'}) · #${input.pr} stays draft` };
  }
  if (!(await ports.ready(input.pr))) return { state: 'draft', host: self, status, line: `capsule pregate on ${self}: ${status} · gh pr ready #${input.pr} failed — stays draft` };
  return { state: 'ready', host: self, status, line: `capsule pregate on ${self}: ${status} · #${input.pr} ready` };
}

export const realCapsulePregatePorts: CapsulePregatePorts = {
  isGitCheckout(cwd) {
    try { return execFileSync('git', ['-C', cwd, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true'; } catch { return false; }
  },
  run(argv, cwd, env, timeoutMs) {
    // async: a batch polls its other capsules while this one gates (a sync wait would freeze the batch for up to timeout_min)
    return new Promise((resolveRun) => {
      let stdout = '';
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(argv[0]!, argv.slice(1), { cwd, env: { ...env } as unknown as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch { resolveRun({ code: null, stdout: '' }); return; }
      const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* gone */ } }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
      child.once('error', () => { clearTimeout(timer); resolveRun({ code: null, stdout }); });
      child.once('close', (code) => { clearTimeout(timer); resolveRun({ code, stdout }); });
    });
  },
  async ready(pr) {
    return (await runGhCliWithResultAsync(['pr', 'ready', String(pr), '-R', REPO])).ok;
  },
};

/** Live: the OPEN PR whose head is `sha` (0 = none / gh unavailable) — through the gh door. */
export async function openPrForHead(sha: string): Promise<number> {
  const r = await runGhCliWithResultAsync(['api', `repos/${REPO}/commits/${sha}/pulls`, '--jq', `[.[] | select(.state=="open" and .head.sha=="${sha}") | .number][0] // 0`]);
  const n = r.ok ? Number(r.stdout.toString('utf8').trim()) : 0;
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** Live wiring for a finished capsule: its head → its PR → runCapsulePregate. Never throws (a skipped/draft line instead). */
export async function capsulePregateAfterDone(checkout: string, headSha: string, deps: {
  readonly policy?: CapsulePregatePolicy; readonly ports?: CapsulePregatePorts; readonly prForHead?: (sha: string) => Promise<number>;
  readonly env?: Readonly<Record<string, string | undefined>>; readonly hostname?: string; readonly hqHost?: string | null;
  readonly newWorkHold?: NewWorkHold; readonly admitted?: boolean;
} = {}): Promise<CapsulePregateOutcome> {
  try {
    const policy = deps.policy ?? loadCapsulePregatePolicy();
    const env = deps.env ?? process.env;
    const host = deps.hostname ?? hostname();
    const hqHost = deps.hqHost !== undefined ? deps.hqHost : hqHostOf(readHqDeclaration());
    const self = capsuleSelfHost(policy, env, host);
    const newWorkHold = deps.newWorkHold !== undefined ? deps.newWorkHold : liveHostNewWorkHold(self);
    const holdOpts: CapsulePregateHoldOptions = { newWorkHold, admitted: deps.admitted };
    // no PR lookup (gh) unless the rule would run here
    const pre = planCapsulePregate(policy, self, hqHost, 1, homedir(), holdOpts);
    if (!pre.run) {
      return pre.refused
        ? { state: 'draft', host: self, status: null, line: `capsule pregate refused: ${pre.reason}` }
        : { state: 'skipped', line: `capsule pregate skipped: ${pre.reason}` };
    }
    const pr = await (deps.prForHead ?? openPrForHead)(headSha);
    return await runCapsulePregate({ pr, checkout, policy, env, hostname: host, hqHost, home: homedir(), ...holdOpts }, deps.ports ?? realCapsulePregatePorts);
  } catch (error) {
    return { state: 'skipped', line: `capsule pregate skipped: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` };
  }
}
interface PregateBirthPolicy {
  readonly repository: string;
  readonly identityKeep: number;
}

export function loadPregateBirthPolicy(): PregateBirthPolicy {
  const path = join(policiesDir(), 'pregate-light.yaml');
  const birth = parse(readFileSync(path, 'utf8'))?.birth;
  if (typeof birth?.repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(birth.repository)
    || !Number.isSafeInteger(birth.identity_keep) || birth.identity_keep <= 0) {
    throw new Error('invalid pregate-light birth policy');
  }
  return { repository: birth.repository, identityKeep: birth.identity_keep };
}

export interface PregateBirthPr {
  readonly number: number;
  readonly state: string;
  readonly isDraft: boolean;
  readonly headRefOid: string;
}

export function admitPregateBirth(pr: PregateBirthPr, enqueue: typeof submitPregateBirth): void {
  if (pr.state === 'OPEN' && pr.isDraft === false && Number.isSafeInteger(pr.number) && pr.number > 0
    && /^[a-f0-9]{40}$/.test(pr.headRefOid)) enqueue(pr.number, pr.headRefOid);
}

/** Use the land receipt-supply requester so the existing collector reaps completed jobs. */
export function submitPregateBirth(
  pr: number, head: string,
  deps: { store: DeskStore; kinds: JobKinds; policy?: PregateBirthPolicy } = {
    store: liveDeskStore(effectiveInstanceRoot()), kinds: loadJobKinds(),
  },
): void {
  const { store, kinds } = deps;
  const policy = deps.policy ?? loadPregateBirthPolicy();
  const kind = kinds.kinds.get(REHOME_KIND);
  if (!kind) throw new Error(`missing desk kind ${REHOME_KIND}`);
  const params = { pr: String(pr), head };
  const key = launchKey(kind, params);
  // Serialize head changes for this PR. Persist identity past the desk's terminal-job GC.
  const by = 'pr-birth-pregate';
  store.withLock(`${by}-${pr}`, () => {
    const now = Date.now();
    // Serialize the shared identity book separately, including writers for other PRs.
    store.withLock(by, () => {
      const marks = store.collected(by);
      if (marks[key] !== undefined) return;
      submit(store, kinds, { kind: REHOME_KIND, by: REHOME_BY, params }, now);
      for (const job of store.list()) {
        if (job.kind === REHOME_KIND && job.params.pr === params.pr && job.params.head !== head && job.status === 'queued') {
          cancel(store, job.key, now);
        }
      }
      const kept = Object.entries({ ...marks, [key]: now }).sort((a, b) => b[1] - a[1]).slice(0, policy.identityKeep);
      store.setCollected(by, Object.fromEntries(kept));
    });
  });
}

/** A hand that used gh directly still reaches the desk when its turn ends. */
export async function pregateHandTurnEnd(checkout: string, deps: {
  readPr?: (checkout: string) => Promise<PregateBirthPr | null>;
  enqueue?: typeof submitPregateBirth;
} = {}): Promise<void> {
  try {
    const readPr = deps.readPr ?? (async (cwd: string) => {
      const policy = loadPregateBirthPolicy();
      const git = gitAt(cwd);
      const revision = git(['rev-parse', '--verify', 'HEAD']);
      const head = revision.stdout.trim();
      if (revision.status !== 0 || !/^[a-f0-9]{40}$/.test(head)) return null;
      const result = await runGhCliWithResultAsync([
        'api', `repos/${policy.repository}/commits/${head}/pulls`, '--jq',
        '[.[] | select(.state == "open" and .head.sha == "' + head + '") | {number, state: "OPEN", isDraft: .draft, headRefOid: .head.sha}][0]',
      ]);
      return result.ok ? JSON.parse(result.stdout.toString('utf8') || 'null') as PregateBirthPr | null : null;
    });
    const pr = await readPr(checkout);
    if (pr) admitPregateBirth(pr, deps.enqueue ?? submitPregateBirth);
  } catch (error) {
    debug.log('pregate.birth', 'hand-enqueue-failed', { error: String(error) }, { level: 'warn' });
  }
}
