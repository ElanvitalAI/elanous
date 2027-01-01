import { appendFileSync, mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { openTestMachines, type TestMachine } from '../test-machines/index.js';
import { codeRevision } from '../../version/code-revision.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { createAppDriver, createMacDriver, createWindowsDriver, startAppOnTestMachine } from './drivers.js';
import { cleanStart, type CleanSession } from './clean-start.js';
import { matchesExpectation } from './expectations.js';
import { resolveStepForSystem } from './per-system.js';
import { updateRepairGoal } from './repair-goal.js';
import type { DriverContext, PlaybookAction, PlaybookAppProcess, PlaybookDriver, PlaybookRunnerOptions, PlaybookStep, RunRecord, RunRow, RunState, StepEvent } from './types.js';
import { KNOWN_MACHINE_KINDS, checkPlaybookSource, loadPlaybook, loadPlaybooks, interpolate, pruneRuns, requireRunId, safeRunId, sha, validRunId, writeJson } from './store.js';

function processAlive(pid: number) { try { process.kill(pid, 0); return true; } catch { return false; } }
function currentCommit(root: string) { return codeRevision(root) ?? 'unknown'; }
function validCommit(value: string) { return /^[0-9a-f]{7,40}$/i.test(value); }
function policyRunLimitMs(root: string): number {
  const path = resolve(existsSync(join(root, 'graphs/policies/browser-playtest.yaml')) ? root : runtimeRoot(), 'graphs/policies/browser-playtest.yaml');
  try { const value = (parse(readFileSync(path, 'utf8')) as { playtest?: { max_run_ms?: unknown } }).playtest?.max_run_ms; if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value; } catch { /* fail closed below */ }
  throw new Error(`test playbook policy missing or malformed: ${path}#playtest.max_run_ms`);
}

const STEP_SETTLE_S = 5; // not-policy: a page that has not answered a click in five seconds is slow for a person too
const LOOK_AGAIN_MS = 250; // not-policy: four looks a second
export class PlaybookRunner {
  readonly root: string; readonly stateRoot: string; readonly runsRoot: string; readonly now: () => Date; readonly pid: number; readonly by: string; readonly drivers: Record<string, PlaybookDriver>;
  private readonly active = new Map<string, PlaybookAppProcess>();
  private readonly stopRequested = new Set<string>();
  private readonly inFlight = new Set<string>();
  constructor(private readonly options: PlaybookRunnerOptions = {}) { this.root = resolve(options.root ?? process.cwd()); this.stateRoot = resolve(options.stateRoot ?? join(this.root, '.elanous')); this.runsRoot = join(this.stateRoot, 'test-playbooks', 'runs'); this.now = options.now ?? (() => new Date()); this.pid = options.pid ?? process.pid; this.by = options.by ?? process.env.USER ?? 'operator'; this.drivers = options.drivers ?? defaultDrivers(); mkdirSync(this.runsRoot, { recursive: true }); this.recoverLostRuns(); }
  private registry() { return openTestMachines({ root: this.stateRoot, clock: this.now }); }
  private recoverLostRuns() { if (!existsSync(this.runsRoot)) return; for (const id of readdirSync(this.runsRoot)) { const file = join(this.runsRoot, id, 'run.json'); if (!existsSync(file)) continue; try { const row = JSON.parse(readFileSync(file, 'utf8')) as RunRecord; if (row.state === 'running' && row.pid !== this.pid && !processAlive(row.pid)) { row.state = 'lost'; row.ended_at = this.now().toISOString(); writeJson(file, row); (this.options.releaseMachine ?? ((machine, asker) => this.registry().release(machine, asker)))(row.machine, row.by); } } catch { /* leave malformed evidence */ } } }
  listMachines() { try { const registry = this.registry(); return registry.list().map(row => ({ id: row.id, kind: row.kind, free: registry.free(row.id), why: row.owner })); } catch { return []; } }
  missingDrivers() { const actions = new Set<PlaybookAction>(loadPlaybooks(this.root).flatMap(playbook => playbook.steps.map(step => step.do))); return [...actions].filter(action => !Object.values(this.drivers).some(driver => driver.actions.includes(action))).map(action => ({ driver: 'missing', action })); }
  listRuns(playbook?: string): RunRow[] { if (!existsSync(this.runsRoot)) return []; return readdirSync(this.runsRoot).filter(validRunId).flatMap(id => { try { const row = JSON.parse(readFileSync(join(this.runsRoot, id, 'run.json'), 'utf8')) as RunRow; return !playbook || row.playbook === playbook ? [row] : []; } catch { return []; } }).sort((a, b) => b.started_at.localeCompare(a.started_at)); }
  show(id: string) { requireRunId(id); const dir = join(this.runsRoot, id); if (!existsSync(dir)) throw new Error(`unknown run: ${id}`); const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')); const steps = existsSync(join(dir, 'steps.jsonl')) ? readFileSync(join(dir, 'steps.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []; const log = existsSync(join(dir, 'log.txt')) ? readFileSync(join(dir, 'log.txt'), 'utf8').split('\n').filter(Boolean) : []; return { run, steps, log }; }
  stop(id: string): RunRow { requireRunId(id); const file = join(this.runsRoot, id, 'run.json'); if (!existsSync(file)) throw new Error(`unknown run: ${id}`); const row = JSON.parse(readFileSync(file, 'utf8')) as RunRecord; if (row.state === 'running' || row.state === 'queued') { this.stopRequested.add(id); const process = this.active.get(id); if (process?.stop) void Promise.resolve(process.stop()).catch(() => undefined); row.state = 'stopped'; row.ended_at = this.now().toISOString(); writeJson(file, row); if (!this.inFlight.has(id)) (this.options.releaseMachine ?? ((machine, asker) => this.registry().release(machine, asker)))(row.machine, row.by); } return row; }
  async run(id: string, options: { machine?: string; kind?: string; commit?: string; inputs?: Record<string, unknown>; replayOf?: string } = {}): Promise<RunRow> {
    const loaded = options.replayOf ? this.loadReplay(options.replayOf, options.commit) : loadPlaybook(id, this.root); const playbook = loaded.playbook; const replayRecord = 'replay' in loaded ? loaded.replay as RunRecord : undefined;
    const inputs = { ...(replayRecord ? replayRecord.inputs : Object.fromEntries(Object.entries(playbook.inputs ?? {}).map(([key, value]) => [key, value.default]))), ...(options.inputs ?? {}) };
    const machineId = options.machine && !KNOWN_MACHINE_KINDS.has(options.machine) ? options.machine : undefined; const machineKind = options.kind ?? (machineId ? undefined : options.machine) ?? replayRecord?.kind ?? playbook.machines[0]!;
    const acquired = this.options.acquireMachine ? this.options.acquireMachine({ kind: machineKind, ...(machineId ? { machineId } : {}), purpose: playbook.area, asker: this.by }) : this.registry().acquire({ kind: machineKind, ...(machineId ? { id: machineId } : {}), purpose: playbook.area, asker: this.by });
    if (!acquired) throw new Error(`no free test machine for ${machineId ?? machineKind}; queued and waiting for another run`);
    const machine = acquired.row; const runId = safeRunId(); this.inFlight.add(runId); const dir = join(this.runsRoot, runId); mkdirSync(join(dir, 'shots'), { recursive: true });
    const commit = options.commit === 'newest' ? currentCommit(this.root) : options.commit ?? (loaded as { commit?: string }).commit ?? this.options.commit ?? currentCommit(this.root);
    const orNewest = !options.commit && !(loaded as { commit?: string }).commit && !this.options.commit;
    const driver = playbook.steps.some(step => step.do.startsWith('app.')) ? (this.drivers.app ?? this.drivers[machine.kind] ?? this.drivers[machineKind]) : (this.drivers[machine.kind] ?? this.drivers[machineKind]);
    const runRecord: RunRecord = { id: runId, playbook: playbook.id, state: 'running', commit, machine: machine.id, by: this.by, started_at: this.now().toISOString(), seconds: 0, first_wrong: null, ...(options.replayOf ? { replay_of: options.replayOf } : {}), pid: this.pid, inputs, kind: machine.kind, playbook_hash: sha(loaded.source) };
    writeJson(join(dir, 'run.json'), runRecord); this.options.onRunCreated?.(runRecord); writeFileSync(join(dir, 'playbook.yaml'), loaded.source); writeFileSync(join(dir, 'log.txt'), `run ${playbook.id} on ${machine.id} commit ${commit}\n`);
    const ctx: DriverContext = { machine, runDir: dir, input: inputs, log: line => appendFileSync(join(dir, 'log.txt'), `${line}\n`) }; const started = Date.now(); let final: RunState = 'ok'; let appProcess: PlaybookAppProcess | undefined; let timedOut = false; let driverStarted = false; const clean: { session: CleanSession | null } = { session: null };
    const limitMs = this.options.runLimitMs ?? policyRunLimitMs(this.root);
    const work = async () => {
      if (!validCommit(commit)) { final = 'not-measured'; ctx.log(`not-measured: missing commit ${commit || '<empty>'}`); return; }
      if (!driver) { final = 'not-measured'; ctx.log(`missing driver for ${machine.kind}`); return; }
      if (machine.kind === 'windows' && machine.entry.prlctl) {
        runRecord.clean = 'no';
        if (replayRecord?.snapshot && replayRecord.snapshot !== machine.snapshot) throw new Error(`not-measured: replay snapshot ${replayRecord.snapshot} differs from ${machine.snapshot}; report to ${machine.owner}`);
        try { clean.session = cleanStart(machine, this.options.cleanIo); }
        catch (error) { throw new Error(`not-measured: clean start on ${machine.id}: ${error instanceof Error ? error.message : String(error)}; report to ${machine.owner}`); }
        if (timedOut || this.stopRequested.has(runId)) { clean.session?.finish(); clean.session = null; final = timedOut ? 'not-measured' : 'stopped'; return; }
        if (clean.session) { runRecord.clean = 'yes'; runRecord.snapshot = clean.session.snapshot; runRecord.clean_seconds = clean.session.seconds; writeJson(join(dir, 'run.json'), runRecord); }
      }
      driverStarted = true;
      const startApp = this.options.startApp ?? (this.options.drivers ? undefined : startAppOnTestMachine);
      if (startApp && playbook.steps.some(step => step.do.startsWith('app.'))) { const home = join(dir, 'home'); mkdirSync(home, { recursive: true });
        try { appProcess = await startApp({ machine, commit, orNewest, runDir: dir, home }); }
        catch (error) {
          if (!timedOut && !this.stopRequested.has(runId)) for (const step of playbook.steps) {
            const skipped: StepEvent = { step: step.id, state: 'not-measured', seconds: 0, says: 'not run because app start failed' };
            appendFileSync(join(dir, 'steps.jsonl'), `${JSON.stringify(skipped)}\n`);
          }
          throw error;
        }
        ctx.app = appProcess; if (appProcess.commit && appProcess.commit !== commit) { runRecord.commit = appProcess.commit; ctx.log(`the machine does not hold ${commit}: its newest build ${appProcess.commit} is used`); } if (appProcess.pid !== undefined) runRecord.app_pid = appProcess.pid; if (appProcess.servicePid !== undefined) runRecord.service_pid = appProcess.servicePid; this.active.set(runId, appProcess); }
      for (const [index, raw] of playbook.steps.entries()) {
        if (this.stopRequested.has(runId) || timedOut) { final = timedOut ? 'not-measured' : 'stopped'; break; }
        const step = interpolate(raw, inputs) as PlaybookStep; const began = Date.now(); let state: 'ok' | 'wrong' | 'not-measured' = 'ok'; let seen: unknown; let pressedKeys: string | string[] | undefined; let picture: string | null = null; let says = '';
        try {
          resolveStepForSystem(step, machine.kind);
          if (!driver.actions.includes(step.do)) { state = 'not-measured'; says = `missing tool: ${driver.name}.${step.do}`; }
          else {
            if (step.expect?.before && driver.look && !matchesExpectation(step.expect.before as Record<string, unknown>, await driver.look(step, ctx), ctx.input)) { state = 'wrong'; says = 'before expectation did not match'; }
            if (state !== 'wrong' && step.do === 'app.open' && driver.open) { await driver.open(ctx); seen = driver.look ? await driver.look(step, ctx) : undefined; }
            else if (state !== 'wrong' && step.do === 'app.close' && driver.close) await driver.close(ctx);
            else if (state !== 'wrong' && step.do === 'look') { if (!driver.look) throw new Error(`not-measured: missing tool: ${driver.name}.look`); seen = await driver.look(step, ctx); }
            else if (state !== 'wrong' && step.do === 'shot') {
              if (!driver.shot) throw new Error(`not-measured: missing tool: ${driver.name}.shot`);
              const candidate = await driver.shot(step, ctx);
              const shots = resolve(dir, 'shots');
              if (!candidate || !resolve(shots, candidate).startsWith(`${shots}/`) || candidate.includes('/') || candidate.includes('\\') || !existsSync(resolve(shots, candidate))) throw new Error('not-measured: picture was not retained in the run folder');
              picture = candidate;
            }
            else if (state !== 'wrong') { if (!driver.act) throw new Error(`not-measured: missing tool: ${driver.name}.${step.do}`); seen = await driver.act(step.do, step, ctx); if (step.do === 'press' && (typeof step.keys === 'string' || Array.isArray(step.keys))) pressedKeys = step.keys; }
            // The page answers a moment after the action: look again until it shows what the step expects or the step's time is over. The picture comes after that.
            const lookUntil = Date.now() + (step.within_s ?? STEP_SETTLE_S) * 1000;
            while (state === 'ok' && step.expect && step.do !== 'app.close' && driver.look && !matchesExpectation(step.expect, seen, ctx.input) && Date.now() < lookUntil && !this.stopRequested.has(runId) && !timedOut) {
              await new Promise(done => setTimeout(done, LOOK_AGAIN_MS)); // wait: the page is still drawing the answer to the action
              seen = await driver.look(step, ctx);
            }
            if (step.shot && step.do !== 'shot') {
              if (!driver.shot) throw new Error(`not-measured: missing tool: ${driver.name}.shot`);
              const candidate = await driver.shot(step, ctx);
              const shots = resolve(dir, 'shots');
              if (!candidate || !resolve(shots, candidate).startsWith(`${shots}/`) || candidate.includes('/') || candidate.includes('\\') || !existsSync(resolve(shots, candidate))) throw new Error('not-measured: picture was not retained in the run folder');
              picture = candidate;
            }
            if (state === 'ok' && step.expect && seen === undefined && driver.look) seen = await driver.look(step, ctx);
            if (state === 'ok' && step.expect && !matchesExpectation(step.expect, seen, ctx.input)) { state = 'wrong'; says = 'expectation did not match'; }
          }
        } catch (error) { says = error instanceof Error ? error.message : String(error); state = /not-measured|debugging port|WebSocket|CDP timeout|port closed|unreachable|inspector/i.test(says) ? 'not-measured' : 'wrong'; }
        const event: StepEvent = { step: step.id, ...(pressedKeys ? { keys: pressedKeys } : {}), state, seconds: Math.max(0, (Date.now() - began) / 1000), ...(step.expect ? { expected: step.expect } : {}), ...(seen !== undefined ? { seen } : {}), ...(picture ? { picture } : {}), ...(says ? { says } : {}) }; appendFileSync(join(dir, 'steps.jsonl'), `${JSON.stringify(event)}\n`); if (state === 'wrong' && !runRecord.first_wrong) runRecord.first_wrong = { step: step.id, says: says || 'wrong' }; if (state !== 'ok') final = state === 'wrong' ? 'wrong' : (final === 'ok' ? 'not-measured' : final); if (state === 'wrong') {
          for (const remaining of playbook.steps.slice(index + 1)) {
            const skipped: StepEvent = { step: remaining.id, state: 'not-measured', seconds: 0, says: `not run after failure at ${step.id}` };
            appendFileSync(join(dir, 'steps.jsonl'), `${JSON.stringify(skipped)}\n`);
          }
          break;
        }
      }
    };
    try {
      let timer: ReturnType<typeof setTimeout> | undefined; const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { timedOut = true; this.stopRequested.add(runId); void appProcess?.stop?.(); reject(new Error(`playbook run limit reached after ${limitMs}ms`)); }, limitMs); }); // wait: the longest a whole run may take; cleared when it ends
      try { await Promise.race([work(), timeout]); } finally { if (timer) clearTimeout(timer); }
    } catch (error) { const message = error instanceof Error ? error.message : String(error); final = timedOut ? 'not-measured' : (/not-measured|debugging port|unreachable|WebSocket|inspector/i.test(message) ? 'not-measured' : 'lost'); ctx.log(message); if (timedOut) ctx.log('not-measured: run timed out; app and service were stopped by exact recorded PIDs'); }
    finally {
      try { for (const always of playbook.always ?? []) if (driverStarted && driver?.actions.includes(always.do) && driver.close) await driver.close(ctx); } catch (error) { ctx.log(`cleanup error: ${error instanceof Error ? error.message : String(error)}`); if (final === 'ok') final = 'lost'; }
      try { if (driverStarted && driver?.close) await driver.close(ctx); } catch { /* preserve result */ }
      try { if (appProcess?.stop) await appProcess.stop(); } catch (error) { ctx.log(`app stop error: ${error instanceof Error ? error.message : String(error)}`); }
      try { clean.session?.finish(); } catch (error) { ctx.log(`not-measured: snapshot cleanup on ${machine.id}: ${error instanceof Error ? error.message : String(error)}; report to ${machine.owner}`); final = 'not-measured'; }
      this.active.delete(runId); this.inFlight.delete(runId); this.stopRequested.delete(runId); runRecord.state = final; runRecord.seconds = (Date.now() - started) / 1000; runRecord.ended_at = this.now().toISOString(); writeJson(join(dir, 'run.json'), runRecord); (this.options.releaseMachine ?? ((machineIdToRelease, asker) => this.registry().release(machineIdToRelease, asker)))(machine.id, this.by); pruneRuns(this.runsRoot, playbook.id, this.listRuns(playbook.id));
    }
    try { updateRepairGoal(this.stateRoot, this.runsRoot, runRecord, playbook.steps); } catch (error) { ctx.log(`repair goal update failed: ${error instanceof Error ? error.message : String(error)}`); }
    return runRecord;
  }
  async startDetached(id: string, options: { machine?: string; kind?: string; commit?: string; inputs?: Record<string, unknown>; replayOf?: string } = {}): Promise<RunRow> {
    if (this.options.drivers || this.options.acquireMachine || this.options.releaseMachine || this.options.startApp || this.options.cleanIo) { const promise = this.run(id, options); await new Promise(resolveTick => setTimeout(resolveTick, 0)); const row = this.listRuns().find(candidate => candidate.state === 'running') ?? this.listRuns()[0]; if (row) { void promise; return row; } return promise; } // wait: one turn, so that the run has written its first row
    const payload = JSON.stringify({ root: this.root, stateRoot: this.stateRoot, by: this.by, commit: this.options.commit, id, options }); const worker = spawn(process.execPath, [fileURLToPath(new URL('./worker.ts', import.meta.url))], { env: { ...process.env, ELANOUS_PLAYBOOK_WORKER: payload }, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    const row = await new Promise<RunRow>((resolveRow, rejectRow) => { let buffer = ''; const timer = setTimeout(() => rejectRow(new Error('playbook runner child did not create a run')), 10_000); worker.stdout?.on('data', chunk => { buffer += String(chunk); const line = buffer.split(/\r?\n/).find(value => value.startsWith('PLAYBOOK_CREATED:')); if (!line) return; clearTimeout(timer); try { resolveRow(JSON.parse(line.slice('PLAYBOOK_CREATED:'.length)) as RunRow); } catch (error) { rejectRow(error); } }); worker.once('error', error => { clearTimeout(timer); rejectRow(error); }); }); if (worker.pid) this.active.set(row.id, { pid: worker.pid, stop: () => { try { process.kill(worker.pid!, 'SIGTERM'); } catch { /* already exited */ } } }); worker.unref(); return row;
  }
  private loadReplay(runId: string, commit?: string) { requireRunId(runId); const dir = join(this.runsRoot, runId); const source = readFileSync(join(dir, 'playbook.yaml'), 'utf8'); const checked = loadPlaybookFromCopy(source, join(dir, 'playbook.yaml')); const record = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as RunRecord; return { playbook: checked, source, file: join(dir, 'playbook.yaml'), replay: record, commit: commit ?? record.commit }; }
}
function loadPlaybookFromCopy(source: string, file: string) { const checked = checkPlaybookSource(source, file); if (!checked.ok) throw new Error('replay copy is invalid: ' + checked.issues.map(issue => issue.message).join('; ')); return checked.playbook!; }
function defaultDrivers(): Record<string, PlaybookDriver> { const port = Number(process.env.ELANOUS_PLAYBOOK_DEBUG_PORT ?? 49292); return { mac: createMacDriver(), windows: createWindowsDriver(), app: Number.isFinite(port) && port > 0 ? createAppDriver({ port }) : { name: 'app', actions: [] } }; }
