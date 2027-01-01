// MISSION-RUN-ONE-PER-GOAL: exercise the actual mission run door; only the worker start is synthetic.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { createMissionOutStore, registerMissionOutCommand } from '../../../agent-mission/mission-out.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/REBUILD-PR-61358-PROOF', status: 'new' } as const;
const contract = contractDocumentBlock({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'A live identical goal is refused', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'Other and completed goals', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Launch synthetic missions', proof }] });

const rebuilt: SimWorldScenario = {
  id: 'REBUILD-PR-61358-PROOF', title: 'Only one live mission runs an identical goal',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'missions'); mkdirSync(root, { recursive: true });
    const file = join(root, 'goal.txt');
    const store = createMissionOutStore(root); let starts = 0;
    const launch = async () => {
      let output = ''; const oldExit = process.exitCode; const cli = new Command();
      registerMissionOutCommand(cli, { stateRoot: () => root, startWorker: () => { starts++; return process.pid; }, write: text => { output += text; }, error: () => {} });
      try { await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'agy', '--prompt', readFileSync(file, 'utf8'), '--workdir', root, '--out', join(root, 'result'), '--json']); }
      finally { process.exitCode = oldExit ?? 0; }
      return JSON.parse(output);
    };
    writeFileSync(file, `First goal\n${contract}`);
    const first = await launch(); assert.equal(first.status, 'running');
    const duplicate = await launch(); assert.equal(duplicate.refused, true); assert.equal(duplicate.missionId, first.missionId); assert.equal(starts, 1);
    writeFileSync(file, `Different goal\n${contract}`);
    assert.equal((await launch()).status, 'running');
    const record = store.read(first.missionId)!; writeFileSync(record.outputPath, 'finished');
    assert.equal((await store.complete(first.missionId)).status, 'completed');
    writeFileSync(file, `First goal\n${contract}`);
    const again = await launch(); assert.equal(again.status, 'running'); assert.notEqual(again.missionId, first.missionId); assert.equal(starts, 3);
    return { ok: true };
  },
};


const mainContract = contractDocumentBlock({ contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'Write an answer', security4: 'none', proof: { kind: 'synthetic', ref: 'bun test src/agent-mission/mission-out.test.ts', status: 'exists' } }], sim: { device: 'supervisors', status: 'exists' }, edges: [{ id: 'E1', case: 'Repeat the goal', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/MISSION-RUN-ONE-PER-GOAL', status: 'new' } }], universe: [{ id: 'U1', universe: 'test', event: 'Run a synthetic mission', proof: { kind: 'sim', ref: 'supervisors/MISSION-RUN-ONE-PER-GOAL', status: 'new' } }] });

const mainScene: SimWorldScenario = {
  id: 'MISSION-RUN-ONE-PER-GOAL', title: 'A live mission refuses the same goal',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'mission-one'), work = join(root, 'work');
    mkdirSync(work, { recursive: true });
    const goal = join(root, 'goal.txt'), other = join(root, 'other.txt');
    writeFileSync(goal, `A synthetic goal.\n${mainContract}`);
    writeFileSync(other, `A different synthetic goal.\n${mainContract}`);
    let starts = 0;
    async function run(file: string) {
      let output = '';
      const cli = new Command();
      registerMissionOutCommand(cli, { stateRoot: () => root, write: s => { output += s; }, error: () => {}, resolveNexusUrl: () => null, startWorker: () => { starts++; return 4242; } });
      await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'agy', '--prompt-file', file, '--workdir', work, '--out', join(root, 'out'), '--json']);
      process.exitCode = 0;
      return JSON.parse(output) as { missionId: string; status?: string; refused?: boolean };
    }
    try {
      const first = await run(goal);
      assert.equal(first.status, 'running', `first launch: ${JSON.stringify(first)}`);
      const second = await run(goal);
      assert.deepEqual(second, { refused: true, missionId: first.missionId, reason: 'A mission with this goal is already running' });
      assert.equal(second.refused, true, 'the second run must be refused');
      assert.equal(second.missionId, first.missionId, 'the refusal names the first mission');
      assert.equal(starts, 1, 'the duplicate must not start a worker');
      const store = createMissionOutStore(root);
      writeFileSync(store.read(first.missionId)!.outputPath, 'synthetic answer');
      assert.equal((await store.complete(first.missionId)).status, 'completed');
      const reopened = await run(goal);
      assert.equal(reopened.status, 'running', 'an ended mission must not block the goal');
      const different = await run(other);
      assert.equal(different.status, 'running', 'a different goal must remain runnable');
      assert.deepEqual([second.refused, second.missionId, store.read(first.missionId)?.status, reopened.status, different.status], [true, first.missionId, 'completed', 'running', 'running']);
      assert.deepEqual([first.status, second.refused, second.missionId, store.read(first.missionId)?.status, reopened.status, different.status, starts], ['running', true, first.missionId, 'completed', 'running', 'running', 3]);
      await store.finish(reopened.missionId, { status: 'cancelled' });
      const [a, b] = await Promise.all([run(goal), run(goal)]);
      assert.equal([a, b].filter(x => x.status === 'running').length, 1, 'concurrent calls start only one mission');
      assert.equal([a, b].filter(x => x.refused === true).length, 1, 'one concurrent call is refused');
      assert.equal(a.missionId, b.missionId, 'concurrent calls name the same mission');
      const legacyGoal = join(root, 'legacy-goal.txt');
      const legacyPrompt = `A legacy goal.\n${mainContract}`;
      writeFileSync(legacyGoal, legacyPrompt);
      const legacy = store.create({ agent: 'agy', prompt: legacyPrompt, cwd: work, outputPath: join(root, 'legacy.tmp'), targetOutputPath: join(root, 'legacy.out') });
      const legacyDuplicate = await run(legacyGoal);
      assert.deepEqual(legacyDuplicate, { refused: true, missionId: legacy.missionId, reason: 'A mission with this goal is already running' }, 'a legacy running record must still block its identical goal');
      assert.equal(starts, 4, 'a legacy duplicate must not start a worker');
      writeFileSync(join(root, 'agent-missions', '12345678-1234-4234-8234-123456789abc.json'), '{broken');
      const third = join(root, 'third.txt');
      writeFileSync(third, `Another synthetic goal.\n${mainContract}`);
      const unread = await run(third);
      assert.equal(unread.refused, true, 'a broken record must not be treated as no existing mission');
      return { ok: true as const };
    } catch (error) {
      const detail = String(error);
      return { ok: false as const, reason: detail.includes('the second run must be refused') ? 'duplicate mission run not refused' : 'mission scene failed before duplicate check', diff: detail.slice(0, 1500) };
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  rebuilt,
  mainScene,
  { ...mainScene, id: 'REBUILD-PR-61685-PROOF', title: 'A live mission refuses the same goal' },
  { ...rebuilt, id: 'GOAL-LAND-REPAIR-62323-PROOF', title: 'Content admission works alongside file admission' },
];
