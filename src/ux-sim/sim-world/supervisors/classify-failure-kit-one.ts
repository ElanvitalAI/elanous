import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFailureEvidence } from '../../../kit/failure-class/run.js';
import { classifyDeath } from '../../../loop-agent/bodies/autopsy.js';
import { diagnoseRun } from '../../../loop-agent/bodies/run-doctor.js';
import { summarizeRunLedger } from '../../../loop-agent/bodies/run-lifecycle-shared.js';
import { liveDeps as supervisorDeps } from '../../../loop-agent/bodies/run-supervisor.js';
import type { SimWorldScenario } from '../types.js';

const expected = {
  supervisor: 'no-progress',
  doctor: 'run:no-progress',
  autopsy: 'run:no-progress',
};

export function classifyFailureKitOne(seed = 1) {
  const root = mkdtempSync(join(tmpdir(), 'sim-classify-failure-'));
  try {
    const runId = `sim-stale-run-${seed}`;
    const at = new Date(0).toISOString();
    const ledgerDir = join(root, 'run-ledger');
    const ledgerPath = join(ledgerDir, `${runId}.jsonl`);
    mkdirSync(ledgerDir);
    writeFileSync(ledgerPath, JSON.stringify({
      timestamp: at, runId, event: 'start', data: {},
    }) + '\n');
    const closed = supervisorDeps(root).closeRun(runId, 'No progress', `run-ledger:${runId}:${at}`);
    if (!closed.ok) throw new Error(closed.line);
    const run = summarizeRunLedger(runId, readFileSync(ledgerPath, 'utf8'));
    if (!run?.terminal?.failed) throw new Error('Supervisor did not persist a failed stop');
    const evidence = runFailureEvidence(run);
    return {
      supervisor: run.terminal.cls,
      doctor: diagnoseRun({ runId, at, graphId: run.graphId, stage: run.stage, ...evidence }).cls,
      autopsy: classifyDeath({ id: runId, ref: runId, at, kind: 'run-died', text: '', ...evidence }).cls,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'CLASSIFY-FAILURE-KIT-ONE',
  title: 'Run lifecycle agents agree on the cause of a stale run',
  async run(ctx) {
    const actual = classifyFailureKitOne(ctx.seed);
    ctx.recorder.event('run-failure-classification', actual);
    return Object.entries(expected).every(([caller, cls]) => actual[caller as keyof typeof actual] === cls)
      ? { ok: true }
      : { ok: false, reason: 'classification-mismatch', diff: JSON.stringify({ expected, actual }) };
  },
}];
