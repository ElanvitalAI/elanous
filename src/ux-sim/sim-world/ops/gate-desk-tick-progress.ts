// GATE-DESK-TICK-SUBTHREAD-TIMEOUT r1 — a desk tick killed mid-step still names the step it died in.
//
// S: the gate-desk agent tick runs in a graph sub-thread capped at 120 s; past it the watchdog SIGKILLs the process group.
// C: 12-18 the tick died at the cap (trigger-health #427658) — its step timings lived only in last-scale.json, written at the very
//    end, so a killed tick left the PREVIOUS good tick's numbers and nothing said which step was slow.
// Q: when a tick is killed inside a step, does the desk know which step and for how long, and does `eln job capacity` say so?
// A: a real child process runs the shipped liveScaleTick with a room read that never returns; once tick-progress.json says
//    «room», the child is SIGKILLed (the watchdog's kill). The next tick writes one tick-diag.jsonl row naming room, the
//    capacity note reads «마지막 틱 끊김: room», and the next tick itself finishes with phase «done».
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deskRoot, liveScaleTick, readTickProgress, tickDiagPath, tickProgressNote, type TickDiagRow, type TickProgress } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const liveModule = resolve(import.meta.dir, '../../../kit/gate-desk/live.ts');

/** Run the shipped tick in a child whose room read blocks; SIGKILL it once its progress record says it is in `room`. */
export async function killTickInRoom(root: string, waitMs = 20_000): Promise<TickProgress | null> { // not-policy: scene wait bound
  mkdirSync(deskRoot(root), { recursive: true });
  const script = join(root, 'blocked-tick.ts');
  writeFileSync(script, `const { liveScaleTick } = await import(${JSON.stringify(liveModule)});
liveScaleTick(${JSON.stringify(root)}, { tickBudgetSec: 30 }, { room: () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${waitMs * 3}); return []; }, laneCap: () => null });
`);
  const child = spawn(process.execPath, [script], { stdio: 'ignore' });
  const deadline = Date.now() + waitMs;
  let seen: TickProgress | null = null;
  try {
    while (Date.now() < deadline) {
      const p = readTickProgress(root);
      if (p?.phase === 'room' && p.pid === child.pid) { seen = p; break; }
      await new Promise(r => setTimeout(r, 50)); // not-policy: scene poll interval
    }
  } finally {
    child.kill('SIGKILL');
    await new Promise<void>(r => { if (child.exitCode !== null || child.signalCode !== null) r(); else child.once('exit', () => r()); });
  }
  return seen;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-TICK-PROGRESS-KILLED',
  title: 'A desk tick SIGKILLed inside its room step leaves the step on disk · the next tick writes the diagnostic row naming it',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk-state');
    ctx.recorder.step('kill-in-room');
    const seen = await killTickInRoom(root);
    if (!seen) return fail('no-progress', 'the child never recorded the room step before the deadline');
    if (seen.phasesSec.jobs === undefined) return fail('jobs-lap', 'the jobs step time was not on the progress record');
    const note = tickProgressNote(readTickProgress(root), Date.now());
    ctx.recorder.event('desk.progress', { seen, note });
    if (!note.startsWith('마지막 틱 끊김: room')) return fail('note', note);

    ctx.recorder.step('next-tick-diagnoses');
    liveScaleTick(root, { tickBudgetSec: 30 }, { room: () => [], laneCap: () => null });
    if (!existsSync(tickDiagPath(root))) return fail('no-diag', 'no tick-diag.jsonl row after the killed tick');
    const rows = readFileSync(tickDiagPath(root), 'utf8').trim().split('\n').map(l => JSON.parse(l) as TickDiagRow);
    ctx.recorder.event('desk.diag', { rows });
    if (rows.length !== 1 || rows[0]!.kind !== 'tick-abandoned' || rows[0]!.phase !== 'room' || rows[0]!.pid !== seen.pid)
      return fail('diag', JSON.stringify(rows));
    const after = readTickProgress(root);
    if (after?.phase !== 'done' || tickProgressNote(after, Date.now()) !== '') return fail('done', JSON.stringify(after));
    liveScaleTick(root, { tickBudgetSec: 30 }, { room: () => [], laneCap: () => null });
    const again = readFileSync(tickDiagPath(root), 'utf8').trim().split('\n').length;
    if (again !== 1) return fail('diag-repeat', `a finished tick added a diagnostic row (${again} rows)`);
    return { ok: true };
  },
}];
