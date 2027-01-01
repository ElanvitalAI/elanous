import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerMissionOutCommand } from '../../../agent-mission/mission-out.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simWorldScenarios as original } from './mission-run-one-per-goal.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61640-PROOF', title: 'File and contract goal claims both refuse duplicate missions',
  async run(ctx) {
    const originalResult = await original[0]!.run(ctx);
    if (!originalResult.ok) return originalResult;
    try {
      const root = join(ctx.universeRoot, 'contract-identity'), work = join(root, 'work');
      mkdirSync(work, { recursive: true });
      const contract = contractDocumentBlock({ contract: 'goal-contract@1', goal: 'identity-proof-61640', core: [{ id: 'C1', claim: 'Proof', security4: 'none', proof: { kind: 'synthetic', ref: 'bun test src/agent-mission/mission-out.test.ts', status: 'exists' } }], sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: 'Duplicate', expect: 'pinned', proof: { kind: 'synthetic', ref: 'bun test src/agent-mission/mission-out.test.ts', status: 'exists' } }], universe: [{ id: 'U1', universe: 'test', event: 'Run', proof: { kind: 'synthetic', ref: 'bun test src/agent-mission/mission-out.test.ts', status: 'exists' } }] });
      let starts = 0;
      async function launch(text: string) {
        const file = join(root, `goal-${text}.txt`);
        writeFileSync(file, `${text}\n${contract}`);
        let output = '';
        const cli = new Command();
        registerMissionOutCommand(cli, { stateRoot: () => root, write: s => { output += s; }, error: () => {}, resolveNexusUrl: () => null, startWorker: () => { starts++; return 4242; } });
        await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'agy', '--prompt-file', file, '--workdir', work, '--out', join(root, 'out'), '--json']);
        process.exitCode = 0;
        return JSON.parse(output);
      }
      const first = await launch('first');
      const second = await launch('changed');
      assert.equal(first.status, 'running', JSON.stringify(first));
      assert.deepEqual(second, { refused: true, reason: 'A mission for this goal is already running', missionId: first.missionId });
      assert.equal(starts, 1);
      return { ok: true as const };
    } catch (error) { return { ok: false as const, reason: 'contract identity claim failed', diff: String(error) }; }
  },
}];
