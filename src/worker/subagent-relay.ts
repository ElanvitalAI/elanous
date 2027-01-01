// Runtime ports are mandatory for relay-capable capsules: freeze must stop new writes/tools;
// park must reap descendants; start must use a fresh context in the SAME cell/branch workspace.
// start/escalate handles must remain addressable by the wrapped port's abort and steer doors.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';
import { checkpoint, readCheckpoint, writeCheckpoint, writeRelayState, type SubagentCheckpoint } from './subagent-checkpoint.js';
import type { SubagentPort, SubagentRun } from './fleet-subagent.js';
export type RelayRisk = Partial<Record<'context_pct' | 'compactions' | 'tool_errors' | 'quality_drift'
  | 'quota_used_pct' | 'memory_growth_mb' | 'wall_budget_pct' | 'host_load', number>> & {
    host?: 'interrupt' | 'park'; authNearLimit?: boolean;
  };
export interface RelayPorts {
  root: string;
  watch(id: string, observe: (risk: RelayRisk) => Promise<void>): () => void;
  freeze(id: string): Promise<void>;
  capture(id: string): Promise<SubagentCheckpoint>;
  lastCheckpoint(id: string): string;
  park(id: string): Promise<void>;
  restore(baton: SubagentCheckpoint): Promise<void>;
  start(baton: SubagentCheckpoint, reason: string): SubagentRun;
  escalate(baton: SubagentCheckpoint, reason: string): SubagentRun;
  now?: () => number;
}
export function relayReason(risk: RelayRisk, root: string): string | null {
  if (risk.host) return `host:${risk.host}`;
  if (risk.authNearLimit) return 'auth';
  for (const [key, value] of Object.entries(risk)) {
    if (typeof value === 'number' && Number.isFinite(value)
      && value >= opsNumber(`subagent-relay.yaml#${key}`, root)) return key;
  }
  return null;
}
type Result = Awaited<SubagentRun['done']>;
type Leg = { reason: string; lostMinutes: number; runner: string; nextRunner?: string; phase: string };
export function relaySubagentPort(port: SubagentPort, io: RelayPorts): SubagentPort {
  const sessions = new Map<string, { abort(): boolean; steer(text: string, from: string): string }>();
  return {
    spawn(input) {
      const dir = join(io.root, 'subagent-relay', 'cell-' + encodeURIComponent(input.label));
      mkdirSync(dir, { recursive: true });
      const lock = join(dir, 'owner');
      writeFileSync(lock, '', { flag: 'wx' }); // A second controller cannot publish the same cell.
      const file = join(dir, 'receipt.json'), batonFile = join(dir, 'baton.json'), previous = join(dir, 'checkpoint.json');
      const legs: Leg[] = [];
      // Recovery belongs to W95 / child-harness: never silently start the cell from zero, even after completion.
      if (existsSync(file)) { rmSync(lock); throw Error('Existing relay receipt requires checkpoint resume'); }
      let current: SubagentRun;
      try { current = port.spawn(input); } catch (e) { rmSync(lock); throw e; }
      const id = current.id, now = io.now ?? Date.now;
      let moving = false, cancelled = false, finished = false, unwatch = () => {};
      let resolve!: (result: Result) => void;
      const done = new Promise<Result>(r => { resolve = r; });
      const receipt = (phase: string) => writeRelayState(file, { cell: input.label, relayCount: legs.length, phase, legs });
      const finish = (result: Result) => {
        if (finished) return;
        finished = true; unwatch(); sessions.delete(id);
        try { receipt(result.ok ? 'complete' : 'stopped'); }
        catch (e) { result = { ok: false, text: `Relay receipt failed: ${String(e)}` }; }
        finally { rmSync(lock, { force: true }); resolve(result); }
      };
      const observe = async (risk: RelayRisk) => {
        if (moving || finished || cancelled) return;
        const reason = relayReason(risk, io.root);
        if (!reason) return;
        moving = true; unwatch();
        try {
          await io.freeze(current.id);
          const baton = checkpoint(await io.capture(current.id));
          if (baton.cell !== input.label) throw Error('Relay cell mismatch');
          // Keep an independently validated last checkpoint before replacing the current baton.
          try { writeCheckpoint(previous, readCheckpoint(io.lastCheckpoint(current.id), baton)); }
          catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
          writeCheckpoint(batonFile, baton);
          readCheckpoint(batonFile, baton);
          const escalate = legs.length + 1 >= opsNumber('subagent-relay.yaml#max_legs', io.root);
          const leg: Leg = { reason, lostMinutes: 0, runner: current.id, phase: 'baton-durable' };
          legs.push(leg); receipt('parking');
          await io.park(current.id);
          await current.done; // Abort acknowledgement alone does not fence tools or child processes.
          if (cancelled) { finish({ ok: false, text: 'Relay cancelled' }); return; }
          let resume: SubagentCheckpoint;
          try { resume = readCheckpoint(batonFile, baton); }
          catch { resume = readCheckpoint(previous, baton); leg.phase = 'checkpoint-fallback'; }
          leg.lostMinutes = Math.max(0, now() - resume.savedAt) / 60_000;
          receipt('restoring');
          await io.restore(resume);
          if (cancelled) { finish({ ok: false, text: 'Relay cancelled' }); return; }
          // Intent is durable BEFORE the new runner can publish anything.
          receipt(escalate ? 'child-harness' : 'starting');
          current = escalate ? io.escalate(resume, reason) : io.start(resume, reason);
          leg.nextRunner = current.id; leg.phase = escalate ? 'child-harness' : 'handed-off'; receipt(leg.phase);
          moving = false;
          attach(!escalate);
        } catch (e) {
          // Fail closed: never launch after an uncertain park / write / restore.
          // freeze already waited for the old runner: a tool that never returns must not keep the body open for good.
          try { port.abort(current.id); await Promise.race([current.done, new Promise(r => { setTimeout(r, 5_000).unref?.(); })]); } catch { /* preserve original failure */ }
          finish({ ok: false, text: cancelled ? 'Relay cancelled' : `Relay requires checkpoint recovery: ${String(e)}` });
        }
      };
      const attach = (watch: boolean) => {
        const run = current;
        run.done.then(r => { if (current === run && !moving) finish(r); }, e => {
          if (current === run && !moving) finish({ ok: false, text: String(e) });
        });
        if (watch) unwatch = io.watch(run.id, risk => current === run ? observe(risk) : Promise.resolve());
      };
      sessions.set(id, {
        abort() { if (finished) return false; cancelled = true; port.abort(current.id); return true; },
        steer(text, from) { if (moving) throw Error('Relay is parking; retry steering'); return port.steer(current.id, text, from); },
      });
      try { attach(true); } catch (e) {
        moving = true;
        void (async () => {
          try { port.abort(current.id); await current.done; } catch { /* report subscription failure */ }
          finish({ ok: false, text: `Relay watch failed: ${String(e)}` });
        })();
      }
      // Read at settlement: a relay may replace the runner and its isolation/brain facts.
      return { id, done, get autopsy() { return current.autopsy; } };
    },
    abort: id => sessions.get(id)?.abort() ?? false,
    steer(id, text, from) {
      const session = sessions.get(id);
      if (!session) throw Error(`No relay session ${id}`);
      return session.steer(text, from);
    },
  };
}
