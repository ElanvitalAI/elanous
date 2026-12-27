// FEDERATION-ONE-SHOT-UP — apply the planner's steps through ports (els doors · trigger registry), one line ⊕ one ledger row each.
// Never stops on one failed step (a reboot recovery that halts at the first refusal leaves the rest dark): each step's outcome is
// written and the exit code is 1 when any change failed. `dryRun` prints the plan only.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  LazySeatReopenRegistry,
  commitLazySeatReopenDelta,
  readLazySeatReopenSnapshot,
  type LazySeatDescriptor,
  type LazySeatReopenExecutionRecord,
} from '../els/core.js';
import type { WorkspaceConfig } from '../els/workspace-config.js';
import { isChange, isHandPoolSeat, needsPerson, planFederationUp, stepLine, type Observed, type UpPolicy, type UpStep } from './up-plan.js';
import { readPartialPromotionScope } from './up-partial-scope.js';

export interface UpPorts {
  readonly observe: () => Promise<Observed>;
  readonly registerLoop: (agent: string) => Promise<string | null>;
  readonly openLoopView: (agent: string, space: string) => Promise<string | null>;
  /** Open a seat tab in `space` on `host` ('local' or a declared host) — returns an error text, null = opened. */
  readonly openSeat: (step: Extract<UpStep, { kind: 'seat' }>) => Promise<string | null>;
  readonly moveTab: (tab: string, space: string) => Promise<string | null>;
  readonly closePane: (pane: string) => Promise<string | null>;
  readonly closeSpace: (id: string) => Promise<string | null>;
  readonly print: (line: string) => void;
  /** Spacing between seat opens (load) — the live port sleeps; tests pass a no-op. */
  readonly pause?: (step: Extract<UpStep, { kind: 'seat' }>) => Promise<void>;
  readonly now?: () => Date;
}

export interface UpResult {
  readonly steps: UpStep[];
  readonly changed: number;
  readonly failed: number;
  readonly person: number;
  readonly deferred?: number;
  readonly lazyRecord?: LazySeatReopenExecutionRecord;
  readonly exitCode: number;
}

export const upLedgerPath = (stateRoot: string): string => join(stateRoot, 'federation', 'up.jsonl');

function seatDescriptorForStep(config: WorkspaceConfig, step: Extract<UpStep, { kind: 'seat' }>): LazySeatDescriptor {
  return {
    seatId: step.seat,
    kind: isHandPoolSeat(config, step.seat, step.space) ? 'hand' : 'coordinator',
    space: step.space,
    host: step.host,
  };
}

export async function federationUp(
  config: WorkspaceConfig,
  ports: UpPorts,
  opts: {
    dryRun?: boolean;
    policy?: UpPolicy;
    ledger?: string;
    lazyRegistry?: LazySeatReopenRegistry;
    lazyStatePath?: string;
    recordRestart?: boolean;
    sessionKey?: string;
    stateRoot?: string;
  } = {},
): Promise<UpResult> {
  const seen = await ports.observe();
  const diskScope = opts.stateRoot ? readPartialPromotionScope(opts.stateRoot) : undefined;
  const effectivePolicy: UpPolicy = {
    keepSpaces: opts.policy?.keepSpaces ?? [],
    ...opts.policy,
    ...(diskScope ? {
      partialPromotion: opts.policy?.partialPromotion ?? diskScope.partialPromotion,
      fullPromotionApproved: opts.policy?.fullPromotionApproved ?? diskScope.fullPromotionApproved,
      ...(opts.policy?.formerPrimaryHost ?? diskScope.formerPrimaryHost
        ? { formerPrimaryHost: opts.policy?.formerPrimaryHost ?? diskScope.formerPrimaryHost }
        : {}),
    } : {}),
  };
  const steps = planFederationUp(config, seen, effectivePolicy);
  const nowDate = ports.now?.() ?? new Date();
  const at = nowDate.toISOString();
  const run = `up-${at}`;
  const write = (row: Record<string, unknown>) => {
    if (!opts.ledger) return;
    try { mkdirSync(dirname(opts.ledger), { recursive: true }); appendFileSync(opts.ledger, `${JSON.stringify({ at, run, ...row })}\n`); } catch { /* the ledger never stops a recovery */ }
  };
  const nowMsFn = () => (ports.now?.() ?? new Date()).getTime();
  const useLazyRegistry = !opts.dryRun && (opts.policy?.lazyHands === true || Boolean(opts.lazyRegistry) || Boolean(opts.lazyStatePath));
  const diskBeforeLoad = !opts.lazyRegistry && useLazyRegistry && opts.lazyStatePath
    ? readLazySeatReopenSnapshot(opts.lazyStatePath)
    : null;
  const registry = useLazyRegistry
    ? (opts.lazyRegistry
      ?? (diskBeforeLoad
        ? LazySeatReopenRegistry.restore(diskBeforeLoad, {
            now: nowMsFn,
            ...(opts.recordRestart !== undefined ? { recordRestart: opts.recordRestart } : {}),
            ...(opts.sessionKey !== undefined ? { sessionKey: opts.sessionKey } : opts.recordRestart === undefined ? { recordRestart: false } : {}),
          })
        : null)
      ?? new LazySeatReopenRegistry({ now: nowMsFn, startedAtMs: nowDate.getTime(), ...(opts.sessionKey ? { sessionKey: opts.sessionKey } : {}) }))
    : null;
  const initialSnap = diskBeforeLoad ?? registry?.snapshot();
  const baseCounts = {
    events: initialSnap?.events.length ?? 0,
    failures: initialSnap?.failures.length ?? 0,
    assignments: initialSnap?.assignments.length ?? 0,
    restarts: initialSnap?.restarts.length ?? 0,
  };
  let changed = 0, failed = 0, person = 0, deferred = 0;
  for (const step of steps) {
    const line = stepLine(step);
    if (needsPerson(step)) person++;
    if (!opts.dryRun && registry && step.kind === 'seat' && step.action === 'defer') {
      const desc = seatDescriptorForStep(config, step);
      if (registry.isOpened(step.seat)) registry.requeueExited(desc);
      else registry.registerDeferred([desc]);
    }
    if (opts.dryRun || (!isChange(step) && !(step.kind === 'seat' && step.action === 'defer'))) {
      if (!opts.dryRun && registry) {
        if (step.kind === 'seat' && (step.action === 'ok' || step.action === 'move')) registry.markOpened(step.seat);
        else if (step.kind === 'loop-view' && (step.action === 'ok' || step.action === 'move')) registry.markOpened(step.agent);
      }
      ports.print(line);
      write({ step, line, result: opts.dryRun ? 'plan' : 'noop' });
      continue;
    }
    const errors: string[] = [];
    const tryDo = async (p: Promise<string | null>): Promise<string | null> => {
      const e = await p.catch((x: unknown) => (x instanceof Error ? x.message : String(x)));
      if (e) errors.push(e);
      return e;
    };
    if (step.kind === 'loop-body') await tryDo(ports.registerLoop(step.agent));
    else if (step.kind === 'loop-view') {
      for (const pane of step.close) await tryDo(ports.closePane(pane));
      if (step.action === 'open') {
        const err = await tryDo(ports.openLoopView(step.agent, step.space));
        const loopDesc: LazySeatDescriptor = { seatId: step.agent, kind: 'loop', space: step.space, host: 'local' };
        if (err) registry?.recordFailed(loopDesc, 'immediate', err);
        else registry?.recordImmediateOpened(loopDesc);
      }
      if (step.action === 'move' && step.tab) {
        await tryDo(ports.moveTab(step.tab, step.space));
        registry?.markOpened(step.agent);
      }
    } else if (step.kind === 'loop-shadow') for (const pane of step.close) await tryDo(ports.closePane(pane));
    else if (step.kind === 'seat') {
      for (const pane of step.close) await tryDo(ports.closePane(pane));
      if (step.action === 'open' || step.action === 'reopen') {
        const err = await tryDo(ports.openSeat(step));
        const seatDesc = seatDescriptorForStep(config, step);
        if (err) registry?.recordFailed(seatDesc, 'immediate', err);
        else registry?.recordImmediateOpened(seatDesc);
        await ports.pause?.(step);
      }
      if (step.action === 'move' && step.tab) {
        await tryDo(ports.moveTab(step.tab, step.space));
        registry?.markOpened(step.seat);
      }
    } else if (step.kind === 'space') await tryDo(ports.closeSpace(step.id));
    if (step.kind === 'seat' && step.action === 'defer') {
      if (errors.length) failed++;
      else deferred++;
      ports.print(errors.length ? `✗ ${line.slice(2)} — ${errors.join(' · ')}` : line);
      write({ step, line, result: errors.length ? 'failed' : 'deferred', ...(errors.length ? { errors } : {}) });
      continue;
    }
    if (errors.length) failed++; else changed++;
    ports.print(errors.length ? `✗ ${line.slice(2)} — ${errors.join(' · ')}` : `✓ ${line.slice(2)}`);
    write({ step, line, result: errors.length ? 'failed' : 'done', ...(errors.length ? { errors } : {}) });
  }
  if (registry && opts.lazyStatePath) {
    try {
      await commitLazySeatReopenDelta(opts.lazyStatePath, baseCounts, registry);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      failed++;
      ports.print(`✗ lazy state save — ${msg}`);
      write({ step: { kind: 'lazy-state', path: opts.lazyStatePath }, line: `lazy state save: ${msg}`, result: 'failed', errors: [msg] });
    }
  }
  const lazyRecord = registry?.executionRecord();
  const summary = `federation up${opts.dryRun ? ' --dry-run' : ''}: ${steps.length} steps · ${opts.dryRun ? `${steps.filter(isChange).length} to change` : `changed ${changed} · failed ${failed}${deferred ? ` · deferred ${deferred}` : ''}`} · needs a person ${person}`;
  ports.print(summary);
  write({ summary, changed, failed, person, ...(deferred ? { deferred } : {}) });
  return { steps, changed, failed, person, ...(deferred ? { deferred } : {}), ...(lazyRecord ? { lazyRecord } : {}), exitCode: failed ? 1 : 0 };
}
