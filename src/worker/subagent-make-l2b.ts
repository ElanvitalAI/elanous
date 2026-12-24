// SUBAGENT-VERB-MAKE-L2B: lifecycle port for CAPSULE-COW-OVERLAY-PATCH.
// Placement remains fleet-pool's responsibility. No filesystem-copy fallback.
import { randomUUID } from 'node:crypto';
import type { SubagentPort, SubagentRun } from './fleet-subagent.js';

type SpawnInput = Parameters<SubagentPort['spawn']>[0];
export interface MakeWorkspace {
  readonly kind: 'apfs-clone' | 'overlay';
  readonly cwd: string;
  readonly base: string;
}
export interface MakeChanges {
  /** Immutable upper-layer revision: checks and commit must consume this exact revision. */
  readonly revision: string;
  readonly files: readonly string[];
  readonly tests: readonly string[];
}
export interface MakeL2bPorts {
  prepare(input: SpawnInput, signal: AbortSignal): Promise<MakeWorkspace>;
  /** Edit-only tools scoped to cwd; no commit, service start or environment mutation. */
  spawn(input: SpawnInput, workspace: MakeWorkspace, signal: AbortSignal): SubagentRun;
  /** Stop writers and freeze the upper before returning the changed-file/test selection. */
  seal(workspace: MakeWorkspace, signal: AbortSignal): Promise<MakeChanges>;
  /** Shared test-peak policy admission. Resolves only when capacity is reserved. */
  testSlot(workspace: MakeWorkspace, signal: AbortSignal): Promise<{ release(): void }>;
  check(kind: 'changed-tests' | 'changed-typecheck', workspace: MakeWorkspace, changes: MakeChanges, signal: AbortSignal): Promise<boolean>;
  /** Commit only the sealed, verified revision; reject stale heads. */
  commit(workspace: MakeWorkspace, changes: MakeChanges, signal: AbortSignal): Promise<string>;
  /** Preserve the upper on failure/promotion; dispose only after handoff or commit. */
  finish(workspace: MakeWorkspace, outcome: 'committed' | 'failed' | 'promoted'): Promise<void>;
  /** Same task/attempt, one L3 handoff; the pool binding must not count this as a retry. */
  promote(input: SpawnInput, workspace: MakeWorkspace, reason: string, signal: AbortSignal): Promise<{ ok: boolean; text: string }>;
  steer(id: string, text: string, from: string): string;
  abort(id: string): boolean;
  observe(event: string, data: Readonly<Record<string, unknown>>): void;
}

/** Raised by the restricted tool dispatcher before performing an L3-only operation. */
export class MakeL3Required extends Error {}

export function createMakeL2bSubagentPort(ports: MakeL2bPorts): SubagentPort {
  const active = new Map<string, { controller: AbortController; child?: string }>();
  return {
    spawn(input) {
      const id = randomUUID();
      const state: { controller: AbortController; child?: string } = { controller: new AbortController() };
      active.set(id, state);
      const signal = state.controller.signal;
      const done = (async () => {
        let workspace: MakeWorkspace | undefined;
        let outcome: 'committed' | 'failed' | 'promoted' = 'failed';
        try {
          signal.throwIfAborted();
          workspace = await ports.prepare(input, signal);
          signal.throwIfAborted();
          if (!['apfs-clone', 'overlay'].includes(workspace.kind) || !workspace.cwd || !workspace.base) {
            throw new Error('L2b requires a CoW workspace and pinned base');
          }
          ports.observe('make.l2b.started', { id, kind: workspace.kind, base: workspace.base });
          const run = ports.spawn(input, workspace, signal);
          state.child = run.id;
          const result = await run.done.finally(() => { state.child = undefined; });
          signal.throwIfAborted();
          if (!result.ok) {
            ports.observe('make.l2b.failed', { id, reason: result.text });
            return result;
          }
          const changes = await ports.seal(workspace, signal);
          if (!changes.revision || !changes.files.length || !changes.tests.length) {
            throw new Error('L2b requires a sealed change and selected tests');
          }
          ports.observe('make.l2b.waiting-test-slot', { id, revision: changes.revision });
          const slot = await ports.testSlot(workspace, signal);
          try {
            signal.throwIfAborted();
            for (const kind of ['changed-tests', 'changed-typecheck'] as const) {
              if (!await ports.check(kind, workspace, changes, signal)) {
                ports.observe('make.l2b.check-result', { id, kind, revision: changes.revision, ok: false });
                throw new Error(`${kind} failed`);
              }
              signal.throwIfAborted();
              ports.observe('make.l2b.check-passed', { id, kind, revision: changes.revision });
            }
          } finally { slot.release(); }
          signal.throwIfAborted();
          const sha = await ports.commit(workspace, changes, signal);
          if (!sha.trim()) throw new Error('Missing commit receipt');
          outcome = 'committed';
          ports.observe('make.l2b.committed', { id, sha, revision: changes.revision });
          return { ok: true, text: `L2b committed ${sha}` };
        } catch (error) {
          if (error instanceof MakeL3Required && workspace && !signal.aborted) {
            ports.observe('make.l2b.promotion', { id, reason: error.message, attemptBurned: false });
            const result = await ports.promote(input, workspace, error.message, signal);
            if (signal.aborted) {
              ports.observe('make.l2b.failed', { id, reason: String(signal.reason) });
              return { ok: false, text: String(signal.reason) };
            }
            outcome = 'promoted';
            return result;
          }
          ports.observe('make.l2b.failed', { id, reason: String(error) });
          return { ok: false, text: String(error) };
        } finally {
          try { if (workspace) await ports.finish(workspace, outcome); }
          finally { active.delete(id); }
        }
      })();
      return { id, done };
    },
    steer(id, text, from) {
      const child = active.get(id)?.child;
      if (!child) throw new Error('L2b is not editing; no active subagent to steer');
      return ports.steer(child, text, from);
    },
    abort(id) {
      const state = active.get(id);
      if (!state) return false;
      state.controller.abort(new Error('L2b cancelled'));
      if (state.child) ports.abort(state.child);
      return true;
    },
  };
}
