import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { appendOrganEvent, organStatePath } from '../../../kit/elan-organ/store.js';
import { dormantState } from '../../../kit/elan-organ/tick.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic live result events enter the production event store; a fresh CLI process reads them.
// Process lifecycle edges (setsid/double-fork/sync-busy/reaper/windows/inherited-fd): n/a;
// this change only reads retained events and renders results, with no worker lifecycle changes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-ORGAN-GEN-HARVEST-LEDGER-PROOF',
  title: 'Generation rows retain distinct result PRs, heads and commit counts',
  async run(ctx) {
    const organ = 'dev-mission';
    const emit = (gen: number, type: string, rest: Record<string, unknown> = {}) =>
      appendOrganEvent(ctx.universeRoot, { organ, gen, ...{ type, ...rest } });
    emit(1, 'organ.formed', { nodes: [{ id: 'input', pr: 99 }] });
    emit(1, 'node.done', { node: 'one', pr: 41, head: 'old', commits: 1 });
    emit(1, 'node.done', { node: 'one', pr: 41, head: 'new', commits: 3 });
    const envelope = { facts: { pr: '42', head: 'second', commits: 2 } };
    emit(1, 'artifact.produced', { envelope });
    emit(1, 'artifact.produced', { envelope });
    emit(1, 'node.failed', { pr: 43 });
    emit(1, 'node.done', { pr: -1 });
    emit(1, 'node.done', { organ: 'other', pr: 44 });
    emit(2, 'node.done', { pr: 41 });
    emit(3, 'organ.formed');
    writeFileSync(organStatePath(ctx.universeRoot, organ), JSON.stringify({ ...dormantState(organ), generation: 4 }));
    const cli = (json: boolean) => simCli(['--config-dir', ctx.universeRoot, 'elan', 'organs', '--organ', organ, ...(json ? ['--json'] : [])],
      { mode: 'spawn', stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot, allowPaths: [['elan', 'organs']] });
    const json = await cli(true);
    assert.equal(json.exitCode, 0, json.stderr);
    const [row] = JSON.parse(json.stdout);
    assert.deepEqual(row.generations, [
      { generation: 1, prCount: 2, results: [{ pr: 41, head: 'new', commits: 3 }, { pr: 42, head: 'second', commits: 2 }] },
      { generation: 2, prCount: 1, results: [{ pr: 41, head: null, commits: null }] },
      { generation: 3, prCount: 0, results: [] },
      { generation: 4, prCount: null, results: [] },
    ]);
    const text = await cli(false);
    assert.equal(text.exitCode, 0, text.stderr);
    assert.ok(text.stdout.includes('generation g1 · PRs 2'));
    assert.ok(text.stdout.includes('PR #41 · head new · commits 3'));
    assert.ok(text.stdout.includes('generation g4 · PRs not recorded'));
    ctx.recorder.event('organ.generation.harvest', { generations: row.generations });
    return { ok: true };
  },
}];
