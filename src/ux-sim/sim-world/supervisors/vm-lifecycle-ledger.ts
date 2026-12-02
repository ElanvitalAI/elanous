// SIM-WORLD supervisors · VM-LIFECYCLE-LEDGER:
// Verifies durable who/why/when VM start/stop/restart ledger, stop restartCommand+diskPreserved guards, projection, and Markdown rendering.
import { join } from 'node:path';
import {
  appendVmLifecycleEvent,
  loadVmLifecycleLedgerPolicy,
  projectVmLifecycleStates,
  readVmLifecycleEvents,
  renderVmLifecycleMarkdown,
} from '../../../resource-ledger/vm-lifecycle-ledger.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadVmLifecycleLedgerPolicy();
  const ledgerPath = join(ctx.universeRoot, `vm-ledger-s${ctx.seed}.jsonl`);
  const t0 = 1_800_000_000_000 + ctx.seed * 60_000;
  const vmId = `vm-sim-${ctx.seed}`;

  let rejectedMissingCmd = false;
  try {
    appendVmLifecycleEvent(
      ledgerPath,
      {
        vmId,
        provider: 'aws',
        action: 'stop',
        actor: 'SEAT-RES',
        reason: 'idle',
        atMs: t0,
        diskPreserved: true,
      },
      { policy },
    );
  } catch {
    rejectedMissingCmd = true;
  }

  appendVmLifecycleEvent(
    ledgerPath,
    {
      vmId,
      provider: 'aws',
      action: 'start',
      actor: 'SEAT-OP',
      reason: 'burst',
      atMs: t0,
    },
    { policy },
  );
  appendVmLifecycleEvent(
    ledgerPath,
    {
      vmId,
      provider: 'aws',
      action: 'stop',
      actor: 'SEAT-RES',
      reason: 'idle_30m',
      atMs: t0 + 1_800_000,
      restartCommand: `eln hosts start ${vmId}`,
      diskPreserved: true,
      diskVolumeId: `vol-${ctx.seed}`,
    },
    { policy },
  );
  appendVmLifecycleEvent(
    ledgerPath,
    {
      vmId,
      provider: 'aws',
      action: 'restart',
      actor: 'SEAT-RES',
      reason: 'queue_surge',
      atMs: t0 + 3_600_000,
    },
    { policy },
  );

  const events = readVmLifecycleEvents(ledgerPath);
  const states = projectVmLifecycleStates(events);
  const md = renderVmLifecycleMarkdown(events);

  const obs = {
    rejectedMissingCmd,
    eventCount: events.length,
    finalState: states[0]?.state,
    diskPreserved: states[0]?.diskPreserved,
    hasRestartCmd: states[0]?.lastRestartCommand === `eln hosts start ${vmId}`,
    mdHasRow: md.includes(`| ${vmId} | aws | running |`) && md.includes('| YES |'),
  };
  ctx.recorder.event('sup:vm-lifecycle-ledger', obs);

  const want = {
    rejectedMissingCmd: true,
    eventCount: 3,
    finalState: 'running',
    diskPreserved: true,
    hasRestartCmd: true,
    mdHasRow: true,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'vm-lifecycle-ledger-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-VM-LIFECYCLE-LEDGER',
    title:
      'VM lifecycle ledger enforces stop restartCommand and diskPreserved, persists who/why/when history, and projects running/stopped views',
    run: runScene,
  },
];
