// PR-LABEL-MISSING-NONBLOCKING-1 — the registered draft-PR handler does not require labels.
// A missing label still opens the draft. No opener is outside that case and stays a branch.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

interface HandlerBody {
  readonly ok?: boolean;
  readonly exit?: string;
  readonly mode?: string;
  readonly number?: number | null;
  readonly preserved?: boolean;
}

async function call(configDir: string, eventFile: string): Promise<HandlerBody> {
  const result = await simCli(['--config-dir', configDir, 'self', 'preserve', eventFile], {
    mode: 'spawn',
    stateRoot: configDir,
    configRoot: configDir,
    allowPaths: [['self', 'preserve']],
    timeoutMs: 60_000,
  });
  if (result.exitCode !== 0) throw new Error(`self preserve exited ${result.exitCode}: ${result.stderr}`);
  return JSON.parse(result.stdout) as HandlerBody;
}

/** Drive the registered handler in one temporary universe. The event has no labels. */
export async function observeMissingLabel(seed: number): Promise<{
  baseline: string;
  opened: boolean;
  number: number | null;
  outsideHeld: boolean;
}> {
  const configDir = mkdtempSync(join(tmpdir(), `pr-label-missing-${seed}-`));
  try {
    const missing = join(configDir, 'missing-label.json');
    writeFileSync(missing, JSON.stringify({
      runId: 'pr-label-missing',
      stage: 'review-blocked',
      reason: 'label set was not observed',
      worktreePath: configDir,
      branch: 'hand-100/pr-label-missing',
      title: 'draft without a label',
      disposition: 'draft-pr',
      open: true,
    }));
    const opened = await call(configDir, missing);
    const outsideFile = join(configDir, 'outside.json');
    writeFileSync(outsideFile, JSON.stringify({
      runId: 'pr-label-outside',
      stage: 'review-blocked',
      reason: 'no opener is outside the missing-label case',
      worktreePath: configDir,
      branch: 'hand-100/pr-label-outside',
      title: 'branch without an opener',
      disposition: 'draft-pr',
      open: false,
    }));
    const outside = await call(configDir, outsideFile);
    return {
      baseline: JSON.stringify({ mode: opened.mode, number: opened.number }),
      opened: opened.ok === true && opened.mode === 'draft-pr' && opened.preserved === true,
      number: opened.number ?? null,
      outsideHeld: outside.ok === true && outside.mode === 'branch' && outside.number === null,
    };
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-LABEL-MISSING-NONBLOCKING',
  title: 'A missing label does not block the registered draft-PR handler',
  async run(ctx) {
    const observed = await observeMissingLabel(ctx.seed);
    ctx.recorder.event('pr-label-missing', observed);
    if (observed.opened && observed.number === 44870 && observed.outsideHeld) return { ok: true };
    return { ok: false, reason: 'label-blocked-draft', diff: JSON.stringify(observed) };
  },
}];
