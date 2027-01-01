import { readdirSync, readFileSync, mkdirSync, writeFileSync, linkSync, unlinkSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { runtimeRoot } from '../instance/cli-bin.js';
import { _getShellApproverForTesting } from '../shell-primitive/runtime.js';
import { commandKey } from '../shell-primitive/approval-cache.js';
import { spawnWindowsPowerShell } from '../platform/win-powershell-child.cjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { resolveStepInput, validateSteps, type ActionStep } from './steps.js';
import { checkJobRequest, describeJob, dropJob, jobCommand, jobIdOf, jobLauncher, jobQuestion, notSchedulable, readJob, writeAnswer, writeJob, type JobAnswer, type JobRequest } from './schedule-jobs.js';

const approvedAction = new AsyncLocalStorage<{ value: unknown; json: string }>();
export function isApprovedActionContext(value: unknown): boolean {
  const context = approvedAction.getStore();
  return !!context && context.value === value && JSON.stringify(value) === context.json;
}

type Action = { steps?: ActionStep[]; name: string; description: string; kind: 'read' | 'change' | 'delete' | 'send'; run: { ps?: string; ts?: string; personal?: { path: string; sha256: string } }; input?: unknown; title?: string; response?: 'envelope'; plan?: boolean };
export function discover(root = runtimeRoot(), configRoot = getElanousConfigDir()): { actions: Action[]; errors: string[] } {
  const actions: Action[] = [], errors: string[] = [];
  const composites: { file: string; action: Action }[] = [];
  for (const [dir, personal] of [[join(root, 'graphs/win-actions'), false], [join(configRoot, 'win-actions'), true]] as const) {
  let files: string[];
  try { files = readdirSync(dir); } catch (e) { if (personal && (e as NodeJS.ErrnoException).code === 'ENOENT') continue; throw e; }
  for (const file of files.filter(f => f.endsWith('.yaml')).sort()) {
    try {
      const a = parse(readFileSync(join(dir, file), 'utf8')) as Action & { id?: string; title?: string };
      if (a && !a.name && a.id) a.name = a.id;
      if (a && !a.description && a.title) a.description = a.title;
      if (a && Object.hasOwn(a, 'steps')) {
        if (!/^[a-z][a-z0-9.-]*$/.test(a.name) || typeof a.description !== 'string' || !['read','change','delete','send'].includes(a.kind) || Object.hasOwn(a, 'run') || Object.keys(a).some(k => !['name', 'id', 'title', 'description', 'kind', 'steps'].includes(k))) throw Error('invalid step action');
        composites.push({ file, action: a });
        continue;
      }
      if (!a || !/^[a-z][a-z0-9.-]*$/.test(a.name) || typeof a.description !== 'string' || !['read','change','delete','send'].includes(a.kind) || !a.run || typeof a.run !== 'object') throw Error('invalid name, description, kind or run');
      if (a.response !== undefined && a.response !== 'envelope') throw Error('invalid response contract');
      const keys = Object.keys(a.run);
      if (keys.length !== 1 || !(personal
        ? keys[0] === 'personal' && typeof a.run.personal?.path === 'string' && isAbsolute(a.run.personal.path) && /^[a-f0-9]{64}$/.test(a.run.personal.sha256)
        : (keys[0] === 'ps' && /^scripts\/win-actions\/[\w.-]+\.ps1$/.test(a.run.ps ?? '')) || (keys[0] === 'ts' && /^src\/win-actions\/[\w.-]+\.ts$/.test(a.run.ts ?? '')))) throw Error('invalid run path');
      if (actions.some(x => x.name === a.name)) throw Error(`duplicate action ${a.name}`);
      actions.push(a);
    } catch (e) { errors.push(`${file}: ${String(e)}`); }
  }
  }
  // Only leaf actions may be referenced, preventing nested workflows and cycles.
  const names = new Set(actions.map(a => a.name));
  for (const { file, action } of composites) {
    try {
      if (actions.some(a => a.name === action.name)) throw Error(`duplicate action ${action.name}`);
      validateSteps(action.steps, names);
      actions.push(action);
    } catch (e) { errors.push(`${file}: ${String(e)}`); }
  }
  return { actions, errors };
}
type Spawn = (file: string, args: string[], env: NodeJS.ProcessEnv, input: string) => { status: number | null; stdout?: string | null; stderr?: string | null; error?: Error };
/** The scheduler's own lines, each told with what the job's file says. */
function withJobFiles(result: unknown, configRoot: string, actions: Action[]): unknown {
  const envelope = result as { ok?: unknown; result?: unknown } | null;
  if (!envelope || typeof envelope !== 'object' || envelope.ok !== true || !Array.isArray(envelope.result)) return result;
  return { ...envelope, result: envelope.result.map(row => row && typeof row === 'object' && !Array.isArray(row) ? describeJob(row as Record<string, unknown>, configRoot, actions) : row) };
}

interface RunOptions { root?: string; configRoot?: string; yes?: boolean; spawn?: Spawn; log?: (line: string) => void; /** The installed program a job starts; found by itself outside of tests. */ launcher?: string }
export async function runAction(name: string, input: unknown, options: RunOptions = {}) {
  const root = options.root ?? runtimeRoot(), configRoot = options.configRoot ?? getElanousConfigDir();
  const { actions, errors } = discover(root, configRoot);
  const action = actions.find(a => a.name === name);
  if (!action) throw Error(`unknown action ${name}${errors.length ? `; ${errors.join('; ')}` : ''}`);
  return executeAction(action, input, options, root, configRoot, actions);
}
function runPowerShell(script: string, action: string, json: string, options: RunOptions, root: string): unknown {
  const run: Spawn = options.spawn ?? ((file, args, env, data) => spawnSync(file, args, { env, input: data, encoding: 'utf8', timeout: 60_000, maxBuffer: 10 * 1024 * 1024 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'ELANOUS_WIN_ACTION'));
  env.ELANOUS_WIN_ACTION = action;
  // A new Windows runs no script files at all in PowerShell 5.1. Our own script says so for itself only, as the installer does;
  // a rule set by a company still wins.
  const child = spawnWindowsPowerShell((file: string, args: string[], childEnv: NodeJS.ProcessEnv) => run(file, args, childEnv, json), ['-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', join(root, script)], env, options.spawn ? 'scene-powershell' : undefined);
  if (child.error || child.status !== 0) throw Error(`PowerShell failed: ${child.error?.message ?? child.stderr ?? child.status}`);
  try { return JSON.parse(child.stdout ?? ''); } catch { throw Error(`PowerShell did not return JSON: ${(child.stdout ?? '').split(/\r?\n/)[0]}`); }
}
/** The new job's file first, then the scheduler in one step; the old file goes only after the scheduler has the new job. */
function addJob(job: { request: JobRequest; launcher: string; going?: Record<string, unknown> }, options: RunOptions, root: string, configRoot: string): unknown {
  const { request, going } = job;
  const file = writeJob(configRoot, request);
  // No answer at all (stopped half way) leaves the file: the scheduler may hold the new job already. Only a clear «no» drops it.
  const answer = runPowerShell('scripts/win-actions/schedule.ps1', 'schedule.add', JSON.stringify({
    name: request.name, days: request.schedule.days, time: request.schedule.time, ...jobCommand(job.launcher, file.arguments),
    description: `Elanous: ${request.action}`, replace: !!going, oldArguments: String(going?.arguments ?? ''),
  }), options, root) as { ok?: boolean; result?: Record<string, unknown> } | null;
  if (answer?.ok !== true) { dropJob(configRoot, file.id); return answer; }
  const old = jobIdOf(answer.result?.oldArguments);
  if (old) dropJob(configRoot, old.id);
  return { ok: true, result: { name: request.name, action: request.action, input: request.input, schedule: request.schedule, nextRun: answer.result?.nextRun ?? null, replaced: !!going } };
}

/**
 * What the task starts. The person said yes when the job was made, so nothing is asked here; that yes counts only for a job the
 * scheduler really holds with this number, whose file was not changed since, and whose action still only reads or changes.
 */
export async function runJob(id: string, sha: string, options: RunOptions = {}): Promise<JobAnswer> {
  const root = options.root ?? runtimeRoot(), configRoot = options.configRoot ?? getElanousConfigDir();
  const job = readJob(configRoot, id, sha);
  let answer: JobAnswer;
  const at = new Date().toISOString();
  try {
    const listed = runPowerShell('scripts/win-actions/schedule.ps1', 'schedule.list', '{}', options, root) as { ok?: boolean; result?: Record<string, unknown>[] };
    const held = listed.ok === true && Array.isArray(listed.result) && listed.result.some(row => { const number = jobIdOf(row.arguments); return number?.id === id && number.sha === sha; });
    if (!held) throw Error('Windows holds no job with this number, so nothing was run.');
    const reason = notSchedulable(job.action, discover(root, configRoot).actions);
    if (reason) throw Error(reason);
    const done = await runAction(job.action, job.input, { ...options, root, configRoot, yes: true });
    const failure = (done.result as { error?: { message?: unknown } } | undefined)?.error?.message;
    answer = { at, ok: done.ok, ...(done.ok ? {} : { message: typeof failure === 'string' ? failure : done.failedStep ? `Stopped at step ${done.failedStep}.` : 'The action did not finish.' }), result: done.result };
  } catch (error) { answer = { at, ok: false, message: error instanceof Error ? error.message : String(error) }; }
  writeAnswer(configRoot, id, answer);
  return answer;
}
async function executeAction(action: Action, input: unknown, options: RunOptions, root: string, configRoot: string, actions: Action[]): Promise<{ ok: boolean; action: string; result?: unknown; approvalRequired?: boolean; kind?: string; input?: unknown; description?: string; failedStep?: string; confirmation?: string }> {
  const name = action.name, start = Date.now();
  let ok = false;
  try {
    if (action.steps) {
      const steps = JSON.parse(JSON.stringify(action.steps)) as ActionStep[];
      const plan = steps.map(step => {
        const leaf = actions.find(candidate => candidate.name === step.do)!;
        return { id: step.id, action: leaf.name, kind: leaf.kind, input: step.input };
      }).filter(step => step.kind !== 'read');
      if (plan.length && !options.yes) {
        const approver = _getShellApproverForTesting();
        const command = ['eln', 'win', 'do', name, '--input', JSON.stringify(plan)];
        const decision = approver ? await approver({ command, cwd: root, approvalKey: commandKey({ command, cwd: root }) }) : 'deny-once';
        if (decision !== 'allow-once' && decision !== 'allow-session') return { ok: false, approvalRequired: true, action: name, input: plan, description: action.description };
      }
      const results: Record<string, unknown> = Object.create(null);
      for (const step of steps) {
        const leaf = actions.find(candidate => candidate.name === step.do)!;
        try {
          const resolved = resolveStepInput(step.input, results);
          // Delete/send always require a separate approval even when the parent used --yes.
          const response = await executeAction(leaf, resolved, { ...options, yes: leaf.kind !== 'delete' && leaf.kind !== 'send' }, root, configRoot, actions);
          if (!response.ok) return { ok: false, action: name, failedStep: step.id, result: { outputs: results, failure: response } };
          results[step.id] = response.result;
        } catch (error) {
          return { ok: false, action: name, failedStep: step.id, result: { outputs: results, error: error instanceof Error ? error.message : String(error) } };
        }
      }
      ok = true;
      return { ok: true, action: name, result: results };
    }
    // Snapshot the exact JSON before asking: neither caller mutation nor a changed input file can alter the approved input.
    const json = JSON.stringify(input);
    if (json === undefined) throw Error('input must be JSON');
    const planOnly = action.plan === true && !!input && typeof input === 'object' && !Array.isArray(input) && !('approvedHash' in input);
    let job: { request: JobRequest; launcher: string; question: string; going?: Record<string, unknown> } | undefined;
    if (name === 'schedule.add') {
      const request = checkJobRequest(JSON.parse(json), actions);
      const launcher = options.launcher ?? jobLauncher(configRoot);
      // Asked first, so that the question can name the job that would go, and so that none goes unnamed.
      const listed = runPowerShell('scripts/win-actions/schedule.ps1', 'schedule.list', '{}', options, root) as { ok?: boolean; result?: Record<string, unknown>[] };
      if (listed.ok !== true || !Array.isArray(listed.result)) return { ok: false, action: name, result: listed };
      const going = listed.result.find(row => String(row.name).toLowerCase() === request.name.toLowerCase());
      if (going && request.replace !== true) return { ok: false, action: name, result: { ok: false, error: { code: 'schedule_name_taken', message: `A job named «${String(going.name)}» already exists. Nothing was changed. Choose another name, or send replace: true to replace it.` }, job: describeJob(going, configRoot, actions) } };
      job = { request, launcher, going, question: jobQuestion(request, going && describeJob(going, configRoot, actions)) };
    }
    if (action.kind !== 'read' && !planOnly && !options.yes) {
      const approver = _getShellApproverForTesting();
      const command = ['eln', 'win', 'do', name, '--input', json];
      const decision = approver ? await approver({ command, cwd: root, approvalKey: commandKey({ command, cwd: root }), ...(job ? { context: job.question } : {}) }) : 'deny-once';
      if (decision !== 'allow-once' && decision !== 'allow-session') {
        const snapshot = JSON.parse(json);
        return { ok: false, approvalRequired: true, action: name, kind: action.kind, input: snapshot, description: action.description,
          ...(job ? { confirmation: job.question } : {}) };
      }
    }
    let result: unknown;
    if (action.run.personal) throw Error('Personal script execution is not available yet');
    if (name === 'scripts.adopt') {
      if (action.run.ps !== 'scripts/win-actions/scripts-inspect.ps1') throw Error('Invalid adoption action');
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected a JSON object');
      const request = input as { path?: unknown; readOnly?: unknown };
      if (typeof request.path !== 'string' || !isAbsolute(request.path) || (request.readOnly !== undefined && typeof request.readOnly !== 'boolean')) throw Error('An absolute path and optional boolean readOnly are required');
      const before = createHash('sha256').update(readFileSync(request.path)).digest('hex');
      const inspected = await runAction('scripts.inspect', { path: request.path }, { ...options, root, configRoot, yes: false });
      const response = inspected.result as { ok?: boolean; result?: { name: string; synopsis: string; input: unknown }; error?: { message?: string } } | undefined;
      if (!inspected.ok || !response?.ok || !response.result) throw Error(response?.error?.message ?? 'Script inspection failed');
      const after = createHash('sha256').update(readFileSync(request.path)).digest('hex');
      if (before !== after) throw Error('Script changed during inspection; try again');
      const base = response.result.name.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^[^a-z]+/, '').replace(/[.-]+$/, '');
      if (!base) throw Error('Script filename cannot form an action name');
      const current = discover(root, configRoot);
      if (current.errors.length) throw Error(`Cannot adopt while action descriptors have errors: ${current.errors.join('; ')}`);
      const used = new Set(current.actions.map(a => a.name));
      let id = base;
      const dir = join(configRoot, 'win-actions');
      mkdirSync(dir, { recursive: true });
      for (;;) {
        if (used.has(id)) { id = `my.${id}`; continue; }
        const descriptor = { name: id, title: response.result.synopsis || response.result.name, description: response.result.synopsis || response.result.name, kind: request.readOnly === true ? 'read' : 'change', input: response.result.input, run: { personal: { path: request.path, sha256: before } } };
        const temp = join(dir, `.${randomUUID()}.json`);
        // ps1-encoding: not-ps1 temporary JSON descriptor linked as a YAML action, not a PowerShell script
        writeFileSync(temp, JSON.stringify(descriptor, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        try {
          linkSync(temp, join(dir, `${id}.yaml`));
          result = { ok: true, result: descriptor };
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          id = `my.${id}`;
        } finally { unlinkSync(temp); }
      }
    } else if (action.run.ps) {
      if (job) result = addJob(job, options, root, configRoot);
      else result = runPowerShell(action.run.ps, action.name, json, options, root);
      if (name === 'schedule.list') result = withJobFiles(result, configRoot, actions);
      if (name === 'schedule.remove') {
        const removed = result as { ok?: boolean; result?: Record<string, unknown> };
        if (removed.ok === true && removed.result) {
          const { oldArguments, ...told } = removed.result;
          const number = jobIdOf(oldArguments);
          if (number) dropJob(configRoot, number.id);
          result = { ok: true, result: told };
        }
      }
    } else {
      const mod = await import(pathToFileURL(join(root, action.run.ts!)).href);
      if (typeof mod.default !== 'function') throw Error('TypeScript action must export a default function');
      const snapshot = JSON.parse(json);
      result = action.kind !== 'read' && !planOnly
        ? await approvedAction.run({ value: snapshot, json }, () => mod.default(snapshot, name))
        : await mod.default(snapshot, name);
      if (JSON.stringify(result) === undefined) throw Error('TypeScript action must return JSON');
    }
    if (action.response === 'envelope') {
      const envelope = result && typeof result === 'object' && !Array.isArray(result) ? result as Record<string, unknown> : null;
      const error = envelope?.error;
      const validError = error && typeof error === 'object' && !Array.isArray(error)
        && typeof (error as Record<string, unknown>).code === 'string'
        && typeof (error as Record<string, unknown>).message === 'string';
      if (!envelope || (envelope.ok === true ? !('result' in envelope) || envelope.result == null : envelope.ok !== false || !validError)) {
        throw Error('invalid JSON result envelope');
      }
    }
    if (result && typeof result === 'object' && 'ok' in result && result.ok === false) return { ok: false, action: name, result };
    ok = true;
    return { ok: true, action: name, result };
  } finally { (options.log ?? (line => console.error(line)))(JSON.stringify({ action: name, kind: action.kind, ok, elapsedMs: Date.now() - start })); }
}
