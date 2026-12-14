import { join } from 'node:path';
import { Command } from 'commander';
import { registerReleaseCommands } from '../../../cli/release-cli.js';
import { runChecklistEvidence, type ChecklistEvidenceRunDeps } from '../../../cli/release-checklist-read-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { devVersion, listChecklist } from '../../../release-loop/checklist.js';
import { simWorldScenarios as existing } from '../supervisors/judge-evidence-accept-sim-run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-EVIDENCE-READS-DONEPROOF',
  title: 'Judge reads persisted doneProof and refuses invalid proof without changing the ledger',
  async run(ctx) {
    // Exercise the existing real CLI add, persisted re-read, planner, tick and evidence-run path.
    const positive = await existing[0]!.run(ctx);
    if (!positive.ok) return positive;
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(ctx.universeRoot, 'programmatic');
      const version = devVersion().split('-')[0]!;
      const id = `${ctx.scenarioId}-INVALID`;
      const program = new Command().exitOverride();
      registerReleaseCommands(program);
      await program.parseAsync(['release', 'checklist', '--version', version, 'add', id, 'Invalid proof',
        '--contract', join(ctx.universeRoot, 'evidence-contract.json'),
        '--proof-universe', 'sim', '--proof-command', 'eln sim run judge/VALID --touched'], { from: 'user' });
      const before = JSON.stringify(listChecklist(version));
      let effects = 0;
      const deps = {
        hqWriteAllowed: () => true,
        readItem: (v: string, key: string) => listChecklist(v).items.find(item => item.id === key),
        cwd: process.cwd(),
        execute: () => { effects++; throw new Error('invalid command executed'); },
        log: () => { effects++; },
        appendEvidence: () => { effects++; },
        dispatch: () => { effects++; throw new Error('invalid command dispatched'); },
      } as unknown as ChecklistEvidenceRunDeps;
      let refused = false;
      try { runChecklistEvidence(version, id, deps); } catch (error) {
        refused = error instanceof Error && error.message.includes('증거 명령을 실행하지 않는다');
      }
      const unchanged = before === JSON.stringify(listChecklist(version));
      ctx.recorder.event('doneproof-negative-observed', { refused, unchanged, effects });
      return refused && unchanged && effects === 0 ? { ok: true } : { ok: false, diff: `Invalid proof: refused=${refused}, unchanged=${unchanged}, effects=${effects}` };
    } finally {
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
  },
}];
