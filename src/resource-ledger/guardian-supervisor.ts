/**
 * GUARDIAN-SUPERVISOR (0.4.12 P1):
 * Unifies resource lease, orphaned PTY, and idle VM reapers behind one declarative
 * `graphs/supervisors/guardian.yaml` graph + `elanous.dev/supervisor/v1` contract.
 */
import { resolve } from 'node:path';
import { runGraph } from '../graph-runner/runner.js';
import type { InProcessHandlerRegistry, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';

export const GUARDIAN_SUPERVISOR_GRAPH_PATH = resolve(
  import.meta.dir,
  '../../graphs/supervisors/guardian.yaml',
);

export interface GuardianSupervisorV1Contract {
  readonly apiVersion: 'elanous.dev/supervisor/v1';
  readonly kind: 'supervisor';
  readonly ref: 'loop:guardian@1';
  readonly role: 'primary';
  readonly supervises: readonly string[];
  readonly signals: readonly { readonly signal: string; readonly actor: 'final' | 'observer' }[];
  readonly authority: readonly string[];
  readonly reportsTo: 'loop:coordinator@1';
  readonly escalation: { readonly to: 'loop:coordinator@1'; readonly silenceAfter: string };
  readonly memory: {
    readonly instance: { readonly read: boolean; readonly write: boolean; readonly promote: 'none' | 'template-candidate'; readonly retention: string };
    readonly template: { readonly read: boolean; readonly write: 'none' | 'gated-promotion'; readonly promote: 'none'; readonly retention: string };
    readonly global: { readonly read: 'none' | 'card-bound-only'; readonly write: 'none'; readonly promote: 'none' };
    readonly provenance: 'required';
  };
}

/** Canonical `elanous.dev/supervisor/v1` contract for the unified guardian cleanup supervisor. */
export const GUARDIAN_SUPERVISOR_V1_CONTRACT: GuardianSupervisorV1Contract = {
  apiVersion: 'elanous.dev/supervisor/v1',
  kind: 'supervisor',
  ref: 'loop:guardian@1',
  role: 'primary',
  supervises: ['resource-reconcile', 'lease-reaper', 'pty-reaper', 'idle-vm-watch'],
  signals: [
    { signal: 'resource.lease.expired', actor: 'final' },
    { signal: 'resource.pty.orphaned', actor: 'final' },
    { signal: 'resource.vm.idle', actor: 'observer' },
  ],
  authority: ['reap-expired-lease', 'reap-dead-pty', 'propose-vm-stop', 'report'],
  reportsTo: 'loop:coordinator@1',
  escalation: { to: 'loop:coordinator@1', silenceAfter: 'PT15M' },
  memory: {
    instance: { read: true, write: true, promote: 'template-candidate', retention: 'P7D' },
    template: { read: true, write: 'gated-promotion', promote: 'none', retention: 'P90D' },
    global: { read: 'card-bound-only', write: 'none', promote: 'none' },
    provenance: 'required',
  },
};

export interface GuardianReaperFinding {
  readonly kind: 'expired-lease' | 'dead-pty' | 'idle-vm' | 'release-reservation';
  readonly id: string;
  readonly host: string;
  readonly action: 'reap' | 'report-only';
  readonly detail?: string;
}

export interface GuardianReapSummary {
  readonly reapedIds: readonly string[];
  readonly skippedIds: readonly string[];
  readonly reportOnlyIds: readonly string[];
}

export interface GuardianSupervisorDeps {
  readonly runId?: string;
  readonly stateRoot?: string;
  readonly graphPath?: string;
  readonly dryRun?: boolean;
  readonly observe: () => Promise<readonly GuardianReaperFinding[]> | readonly GuardianReaperFinding[];
  readonly reap: (
    reapable: readonly GuardianReaperFinding[],
    opts: { readonly dryRun: boolean },
  ) => Promise<GuardianReapSummary> | GuardianReapSummary;
  readonly report?: (summary: GuardianReapSummary & { readonly totalFindings: number }) => Promise<void> | void;
}

export interface GuardianSupervisorRunResult {
  readonly ok: boolean;
  readonly runId: string;
  readonly path: readonly string[];
  readonly totalFindings: number;
  readonly reapedIds: readonly string[];
  readonly reportOnlyIds: readonly string[];
  readonly error?: string;
}

/** Execute the unified guardian cleanup recipe via `runGraph(graphs/supervisors/guardian.yaml)`. */
export async function runGuardianSupervisor(
  deps: GuardianSupervisorDeps,
): Promise<GuardianSupervisorRunResult> {
  const dryRun = deps.dryRun ?? false;
  let observedFindings: readonly GuardianReaperFinding[] = [];
  let reapSummary: GuardianReapSummary = { reapedIds: [], skippedIds: [], reportOnlyIds: [] };
  let failureMessage: string | undefined;

  const inProcessHandlers: InProcessHandlerRegistry = {
    'guardian-observe': async (): Promise<InProcessHandlerResult> => {
      try {
        observedFindings = await deps.observe();
        if (observedFindings.length === 0) {
          return {
            ok: true,
            outcome: 'clean',
            result: { totalFindings: 0 },
            evidence: { findings: 0, dryRun },
          };
        }
        return {
          ok: true,
          outcome: 'findings',
          result: { totalFindings: observedFindings.length },
          evidence: { findings: observedFindings.length, dryRun },
        };
      } catch (error) {
        failureMessage = error instanceof Error ? error.message : String(error);
        return { ok: false, outcome: 'failed', error: failureMessage };
      }
    },

    'guardian-reap': async (): Promise<InProcessHandlerResult> => {
      try {
        const reapable = observedFindings.filter((f) => f.action === 'reap');
        const reportOnly = observedFindings.filter((f) => f.action === 'report-only').map((f) => f.id);
        const raw = await deps.reap(reapable, { dryRun });
        reapSummary = {
          reapedIds: [...raw.reapedIds],
          skippedIds: [...raw.skippedIds],
          reportOnlyIds: [...new Set([...reportOnly, ...raw.reportOnlyIds])],
        };
        return {
          ok: true,
          outcome: 'ok',
          result: reapSummary,
          evidence: {
            reapedCount: reapSummary.reapedIds.length,
            reportOnlyCount: reapSummary.reportOnlyIds.length,
            dryRun,
          },
        };
      } catch (error) {
        failureMessage = error instanceof Error ? error.message : String(error);
        return { ok: false, outcome: 'failed', error: failureMessage };
      }
    },

    'guardian-report': async (): Promise<InProcessHandlerResult> => {
      try {
        await deps.report?.({
          ...reapSummary,
          totalFindings: observedFindings.length,
        });
        return {
          ok: true,
          outcome: 'ok',
          result: { reported: true, totalFindings: observedFindings.length },
          evidence: { reported: true },
        };
      } catch (error) {
        failureMessage = error instanceof Error ? error.message : String(error);
        return { ok: false, outcome: 'failed', error: failureMessage };
      }
    },
  };

  const state = await runGraph(deps.graphPath ?? GUARDIAN_SUPERVISOR_GRAPH_PATH, {
    ...(deps.runId ? { runId: deps.runId } : {}),
    quiet: true,
    routeGraphEvents: false,
    deps: {
      root: deps.stateRoot ?? effectiveInstanceRoot(),
      inProcessHandlers,
    },
  });

  const ok = state.path.at(-1) === 'done' && !failureMessage;
  return {
    ok,
    runId: state.runId,
    path: [...state.path],
    totalFindings: observedFindings.length,
    reapedIds: reapSummary.reapedIds,
    reportOnlyIds: reapSummary.reportOnlyIds,
    ...(failureMessage ? { error: failureMessage } : {}),
  };
}
