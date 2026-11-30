// FEDERATION-ONE-SHOT-UP — apply the planner's steps through ports (els doors · trigger registry), one line ⊕ one ledger row each.
// Never stops on one failed step (a reboot recovery that halts at the first refusal leaves the rest dark): each step's outcome is
// written and the exit code is 1 when any change failed. `dryRun` prints the plan only.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { WorkspaceConfig } from '../els/workspace-config.js';
import { isChange, needsPerson, planFederationUp, stepLine, type Observed, type UpPolicy, type UpStep } from './up-plan.js';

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

export interface UpResult { readonly steps: UpStep[]; readonly changed: number; readonly failed: number; readonly person: number; readonly exitCode: number }

export const upLedgerPath = (stateRoot: string): string => join(stateRoot, 'federation', 'up.jsonl');

export async function federationUp(config: WorkspaceConfig, ports: UpPorts, opts: { dryRun?: boolean; policy?: UpPolicy; ledger?: string } = {}): Promise<UpResult> {
  const seen = await ports.observe();
  const steps = planFederationUp(config, seen, opts.policy);
  const at = (ports.now?.() ?? new Date()).toISOString();
  const run = `up-${at}`;
  const write = (row: Record<string, unknown>) => {
    if (!opts.ledger) return;
    try { mkdirSync(dirname(opts.ledger), { recursive: true }); appendFileSync(opts.ledger, `${JSON.stringify({ at, run, ...row })}\n`); } catch { /* the ledger never stops a recovery */ }
  };
  let changed = 0, failed = 0, person = 0;
  for (const step of steps) {
    const line = stepLine(step);
    if (needsPerson(step)) person++;
    if (opts.dryRun || !isChange(step)) { ports.print(line); write({ step, line, result: opts.dryRun ? 'plan' : 'noop' }); continue; }
    const errors: string[] = [];
    const tryDo = async (p: Promise<string | null>) => { const e = await p.catch((x: unknown) => (x instanceof Error ? x.message : String(x))); if (e) errors.push(e); };
    if (step.kind === 'loop-body') await tryDo(ports.registerLoop(step.agent));
    else if (step.kind === 'loop-view') {
      for (const pane of step.close) await tryDo(ports.closePane(pane));
      if (step.action === 'open') await tryDo(ports.openLoopView(step.agent, step.space));
      if (step.action === 'move' && step.tab) await tryDo(ports.moveTab(step.tab, step.space));
    } else if (step.kind === 'loop-shadow') for (const pane of step.close) await tryDo(ports.closePane(pane));
    else if (step.kind === 'seat') {
      for (const pane of step.close) await tryDo(ports.closePane(pane));
      if (step.action === 'open' || step.action === 'reopen') { await tryDo(ports.openSeat(step)); await ports.pause?.(step); }
      if (step.action === 'move' && step.tab) await tryDo(ports.moveTab(step.tab, step.space));
    } else if (step.kind === 'space') await tryDo(ports.closeSpace(step.id));
    if (errors.length) failed++; else changed++;
    ports.print(errors.length ? `✗ ${line.slice(2)} — ${errors.join(' · ')}` : `✓ ${line.slice(2)}`);
    write({ step, line, result: errors.length ? 'failed' : 'done', ...(errors.length ? { errors } : {}) });
  }
  const summary = `federation up${opts.dryRun ? ' --dry-run' : ''}: ${steps.length} steps · ${opts.dryRun ? `${steps.filter(isChange).length} to change` : `changed ${changed} · failed ${failed}`} · needs a person ${person}`;
  ports.print(summary);
  write({ summary, changed, failed, person });
  return { steps, changed, failed, person, exitCode: failed ? 1 : 0 };
}
