import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkFleetManual, readManual } from '../../../../scripts/subagent-fleet-manual-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-FLEET-MANUAL',
  title: 'Verify the linked fleet ladder, placement, KPIs and stop conditions',
  async run(ctx) {
    const manual = readManual();
    const entry = readFileSync(resolve(import.meta.dir, '../../../../docs/handbook/ENTRY-MAP-2026-10-15.md'), 'utf8');
    const linked = /\[[^\]]+\]\(\.\.\/manual\/MANUAL-subagent-fleet-ladder\.md\)/.test(entry);
    const missing = [
      'explicit `isolationTags` replace the verb fallback',
      'Concurrent writers need separate uppers',
      'subagent jobs / all jobs',
      'fleet landings/h',
      'UAC / secure desktop requires **needs-human**',
      'never reclaim a live lease',
    ].filter(rule => !manual.replace(/\s+/g, ' ').includes(rule));
    const errors = checkFleetManual(manual);
    ctx.recorder.event('fleet.manual.checked', { linked, missing, errors });
    if (!linked || missing.length || errors.length) {
      return simWorldFailure(JSON.stringify({ linked, missing, errors }), 'Fleet manual or index drifted');
    }

    // Corrupt only the isolated copy. Each fault must produce its own diagnostic.
    const fixture = join(ctx.universeRoot, 'drift.md');
    writeFileSync(fixture, manual.replace('--tasks', '--removed-fixture-option')
      .replace('$WORKER_HOSTS', 'worker.invalid'));
    const faults = checkFleetManual(readFileSync(fixture, 'utf8'));
    ctx.recorder.event('fleet.manual.faults', { faults });
    if (!faults.some(error => /^unknown-flag:\d+:--removed-fixture-option /.test(error))
      || !faults.includes('literal-host')) {
      return simWorldFailure(JSON.stringify(faults), 'Expected CLI drift and literal host diagnostics');
    }
    return { ok: true };
  },
}];
