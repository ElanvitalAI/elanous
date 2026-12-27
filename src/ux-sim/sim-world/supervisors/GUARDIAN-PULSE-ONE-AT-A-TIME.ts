// Initialize the resource-facts entry before the homeostasis graph to avoid its cyclic import on a fresh child process.
import '../../../kit/resource-facts/get.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installCliShutdown, needsCliWatchdog, runCliWatchdog } from '../../../cli/cli-shutdown.js';
import { pendingPulseTimeouts, readPulseStep, runGuardianPulseTurn } from '../../../kit/guardian-pulse/pulse-turn.js';
import { readHeldTick } from '../../../kit/tick-lock/locked-tick.js';
import { kitPorts, outerPorts, spawnDoor } from '../../../kit/homeostasis/live.js';
import type { KitPolicy } from '../../../kit/homeostasis/spec.js';
import type { SimWorldScenario } from '../types.js';

interface Fixture { capSec: number; outerCapSec: number; startupMs: number; pollMs: number; endMs: number; skipMs: number; ledgerSlackSec: number; testMs: number }
export const { fixture } = Bun.YAML.parse(readFileSync(new URL('../../worlds/packs/supervisors/guardian-pulse-one-at-a-time.yaml', import.meta.url), 'utf8')) as { fixture: Fixture };
const entry = fileURLToPath(import.meta.url);
const home = (root: string) => join(root, 'loop-agents', 'guardian');
export const EXPECTED_RUNS = 3; // reason: one timed out and two completed.

async function child(): Promise<void> {
  const args = process.argv.slice(2);
  if (needsCliWatchdog(args)) return runCliWatchdog({ pulseScene: { root: process.env.PULSE_SCENE_ROOT ?? process.env.ELANOUS_STATE_DIR!, capSec: fixture.capSec } });
  installCliShutdown(args);
  const root = process.env.PULSE_SCENE_ROOT ?? process.env.ELANOUS_STATE_DIR!;
  const result = await runGuardianPulseTurn(root, async step => {
    appendFileSync(join(root, 'runs'), `${process.pid} ${process.ppid}\n`);
    step(process.env.PULSE_SCENE_HOLD === '1' ? 'synchronous-loop' : 'finish');
    if (process.env.PULSE_SCENE_HOLD === '1') for (;;) { /* block the event loop */ }
    writeFileSync(join(home(root), 'last-pulse.json'), 'finished');
    const timeouts = pendingPulseTimeouts(root);
    return { at: new Date().toISOString(), pulseTimeoutCursor: timeouts.cursor, pulseTimeouts: timeouts.rows };
  });
  if ('skipped' in result) console.log(JSON.stringify(result));
}

export async function pulseScene(root: string) {
  mkdirSync(home(root), { recursive: true });
  const snapshot = join(home(root), 'last-pulse.json');
  writeFileSync(snapshot, 'before');
  const args = [process.execPath, entry, 'loop', 'guardian', 'pulse'];
  const env = { ...process.env, PULSE_SCENE_ROOT: root, PULSE_SCENE_HOLD: '1' };
  const starter = Bun.spawn(['/bin/sh', '-c', '"$@" & wait', 'starter', ...args], { env, stdout: 'ignore', stderr: 'ignore' });
  const until = async (predicate: () => boolean, timeout: number) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (predicate()) return true;
      await Bun.sleep(fixture.pollMs); // wait-reason: observe child process state without a fixed startup delay.
    }
    return false;
  };
  let holderPid = 0;
  let holderSince = '';
  try {
    const started = await until(() => {
      const holder = readHeldTick(home(root), Date.now());
      if (!holder || readPulseStep(root, holder.pid) !== 'synchronous-loop') return false;
      holderPid = holder.pid;
      holderSince = holder.startedAt;
      return true;
    }, fixture.startupMs);
    if (!started) throw new Error('pulse did not start');
    starter.kill('SIGKILL');
    await starter.exited; // wait-reason: confirm the starter is gone before racing the watchdogs.
    const door = spawnDoor(['loop', 'guardian', 'pulse'], root, 'scene');
    const restart = kitPorts(root).restart('guardian');
    const skipStart = Date.now();
    const starts = [Bun.spawn(args, { env, stdout: 'pipe', stderr: 'pipe' }), Bun.spawn(args, { env, stdout: 'pipe', stderr: 'pipe' })];
    const skipped = await Promise.all(starts.map(async p => ({ code: await p.exited, out: await new Response(p.stdout).text() }))); // wait-reason: collect both contenders' results.
    const skipFast = Date.now() - skipStart < fixture.skipMs;
    const untouched = readFileSync(snapshot, 'utf8') === 'before';
    const outerRoot = join(root, 'outer');
    mkdirSync(home(outerRoot), { recursive: true });
    const outer = outerPorts(outerRoot, {} as KitPolicy, (argv, state, tag, cap) => spawnDoor(argv, state, tag, cap,
      actual => ['/usr/bin/env', `PULSE_SCENE_ROOT=${outerRoot}`, 'PULSE_SCENE_HOLD=0', process.execPath, entry, ...actual]));
    const outerDoor = outer.door(['loop', 'guardian', 'pulse']);
    const outerFinished = await until(() => existsSync(join(home(outerRoot), 'last-tick.json')) && !readHeldTick(home(outerRoot), Date.now()), fixture.startupMs); // wait-reason: observe the outer door's real child.
    const outerCapped = outerDoor.ok && outerDoor.line.includes(`cap ${fixture.outerCapSec}s`) && outerFinished;
    const ended = await until(() => !readHeldTick(home(root), Date.now()), fixture.endMs);
    if (!ended) throw new Error('pulse survived its deadline');
    const cases = join(home(root), 'cases.jsonl');
    const rows = existsSync(cases) ? readFileSync(cases, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { subject?: string; extra?: { step?: string; elapsedSec?: number; build?: { version?: string; source?: string } } }) : [];
    const timeout = rows.find(row => row.subject === 'pulse-timeout')?.extra;
    const recorded = timeout?.step === 'synchronous-loop' && typeof timeout.elapsedSec === 'number' && timeout.elapsedSec >= fixture.capSec
      && timeout.elapsedSec < fixture.capSec + fixture.ledgerSlackSec && !!timeout.build?.version && !!timeout.build.source;
    const next = Bun.spawn(args, { env: { ...env, PULSE_SCENE_HOLD: '0' }, stdout: 'ignore', stderr: 'pipe' });
    const nextCode = await next.exited; // wait-reason: the next holder must finish before reading its report.
    const firstReport = readFileSync(join(home(root), 'last-tick.json'), 'utf8');
    const again = Bun.spawn(args, { env: { ...env, PULSE_SCENE_HOLD: '0' }, stdout: 'ignore', stderr: 'pipe' });
    const againCode = await again.exited; // wait-reason: the following report proves the timeout is not repeated.
    const secondReport = JSON.parse(readFileSync(join(home(root), 'last-tick.json'), 'utf8')) as { pulseTimeouts?: unknown[] };
    const runs = readFileSync(join(root, 'runs'), 'utf8').trim().split('\n').length;
    const lossRoot = join(root, 'guard-loss');
    mkdirSync(home(lossRoot), { recursive: true });
    const loss = Bun.spawn(args, { env: { ...env, PULSE_SCENE_ROOT: lossRoot }, stdout: 'ignore', stderr: 'ignore' });
    let lossPid = 0;
    let guardLoss = false;
    try {
      const ready = await until(() => {
        const h = readHeldTick(home(lossRoot), Date.now());
        if (!h || readPulseStep(lossRoot, h.pid) !== 'synchronous-loop') return false;
        lossPid = h.pid; return true;
      }, fixture.startupMs);
      if (ready) {
        const guardPid = Number(readFileSync(join(lossRoot, 'runs'), 'utf8').trim().split(' ')[1]);
        process.kill(guardPid, 'SIGKILL');
        guardLoss = await until(() => !readHeldTick(home(lossRoot), Date.now()), fixture.endMs);
      }
    } finally {
      try { loss.kill('SIGKILL'); } catch { /* already exited */ }
      if (lossPid && readHeldTick(home(lossRoot), Date.now())?.pid === lossPid) try { process.kill(lossPid, 'SIGKILL'); } catch { /* already exited */ }
      await loss.exited; // wait-reason: reap the guard-loss fixture.
    }
    const termRoot = join(root, 'term');
    mkdirSync(home(termRoot), { recursive: true });
    const stuck = Bun.spawn(args, { env: { ...env, PULSE_SCENE_ROOT: termRoot }, stdout: 'ignore', stderr: 'ignore' });
    let termEnds = false;
    try {
      const ready = await until(() => { const h = readHeldTick(home(termRoot), Date.now()); return !!h && readPulseStep(termRoot, h.pid) === 'synchronous-loop'; }, fixture.startupMs);
      stuck.kill('SIGTERM');
      termEnds = ready && await until(() => !readHeldTick(home(termRoot), Date.now()), fixture.skipMs);
    } finally { stuck.kill('SIGKILL'); await stuck.exited; /* wait-reason: reap the stopped pulse. */ }
    return { started, termEnds, skipped: skipFast && skipped.every(s => s.code === 0 && s.out.includes(String(holderPid)) && s.out.includes(holderSince) && s.out.includes('synchronous-loop')), untouched,
      youngDoor: door.line.includes('already running') && restart.line.includes('already running'), outerCapped, ended, recorded, guardLoss, reportedOnce: firstReport.includes('synchronous-loop') && againCode === 0 && secondReport.pulseTimeouts?.length === 0,
      next: nextCode === 0 && readFileSync(snapshot, 'utf8') === 'finished', runs };
  } finally {
    try { starter.kill('SIGKILL'); } catch { /* already exited */ }
    if (holderPid && readHeldTick(home(root), Date.now())?.pid === holderPid) try { process.kill(holderPid, 'SIGKILL'); } catch { /* already exited */ }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-PULSE-ONE-AT-A-TIME', title: 'One pulse survives its starter and ends at its limit',
  async run(ctx) {
    const r = await pulseScene(ctx.universeRoot);
    ctx.recorder.event('guardian-pulse-one-at-a-time', r);
    return r.started && r.skipped && r.untouched && r.youngDoor && r.outerCapped && r.ended && r.recorded && r.guardLoss && r.termEnds && r.reportedOnce && r.next && r.runs === EXPECTED_RUNS
      ? { ok: true } : { ok: false, diff: JSON.stringify(r) };
  },
}];

if (import.meta.main) await child();
