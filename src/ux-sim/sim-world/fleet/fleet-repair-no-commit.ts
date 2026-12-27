import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { repairWorld } from '../supervisors/FLEET-BATCH-PR-REPAIR-NO-COMMIT.js';
import { bootProof, commitProof, spawnProof } from '../supervisors/GOAL-FLEET-REPAIR-NO-COMMIT-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-REPAIR-NO-COMMIT',
  title: 'Fleet capsules use live agy, deliver repairs and refuse closed PRs',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'fleet-repair-'));
    try {
      const model = `agy:${catalogRouteModelId('gemini-acp-medium')}`;
      const world = repairWorld(join(root, 'open'), [7], { ELANOUS_LLM_MODEL: model });
      const { agy, claude, ...isolated } = bootProof(mkdtempSync(join(root, 'brain-')));
      ctx.recorder.event('fleet.boot', { agy, claude, ...isolated });
      if (agy.provider !== 'acp:agy' || !agy.asked || agy.fake || agy.reply !== 'one two three'
        || claude.provider !== 'acp:claude'
        || Object.values(isolated).some(route => route.provider !== 'test-fake-llm' || route.requests !== 0))
        return simWorldFailure('Unexpected capsule brain or isolation mode');

      const repoRoot = join(import.meta.dir, '../../../..');
      const acpHome = mkdtempSync(join(root, 'acp-'));
      const acpLog = join(acpHome, 'calls.jsonl');
      writeFileSync(join(acpHome, ACP_LLM_BACKENDS.agy.bin.command),
        `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\n[ "$1" = "-p" ] && exit 0\nexec "${process.execPath}" "$ACP_FIXTURE"\n`, { mode: 0o755 });

      const end = await world.spawn(7, { start(argv, cwd, env) {
        const stateDir = join(root, 'open', '.elanous-test');
        mkdirSync(stateDir, { recursive: true });
        writeFileSync(join(stateDir, 'config.json'), JSON.stringify({
          acp: { binaryPaths: { agy: join(acpHome, ACP_LLM_BACKENDS.agy.bin.command) } },
        }));
        return realChildHarnessHost.start(argv, cwd, {
          ...env, HOME: acpHome, ELANOUS_CONFIG_DIR: stateDir, ELANOUS_STATE_DIR: stateDir, ELANOUS_STATE_DIR_SOURCE: 'derived',
          PATH: `${acpHome}${delimiter}${process.env.PATH ?? ''}`,
          ACP_FIXTURE: join(repoRoot, 'test/fixtures/fake-acp-llm-server.ts'), FAKE_ACP_LLM_CALL_LOG: acpLog,
          GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid',
          GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid',
        });
      } });
      ctx.recorder.event('fleet.delivery', end);
      if (!existsSync(acpLog)) return simWorldFailure('Capsule child did not reach agy: ' + end.reason);
      const calls = readFileSync(acpLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { method?: string; params?: { mcpServers?: unknown[] } });
      if (!calls.some(call => call.method === 'session/new' && Array.isArray(call.params?.mcpServers) && call.params.mcpServers.length > 0)
        || !calls.some(call => call.method === 'session/prompt' && JSON.stringify(call.params).includes('MARK:fleet-repair')))
        return simWorldFailure('Capsule coding session did not reach agy with tools: ' + JSON.stringify({ calls: calls.map(call => ({ method: call.method, mcpServers: call.params?.mcpServers?.length })), end: end.reason }));
      const tip = world.remoteHead(7);
      if (end.state !== 'done' || world.parentOf(world.parentOf(tip)) !== world.heads.get(7)
        || !world.has(tip, 'answer.txt')
        || realChildHarnessHost.git(join(root, 'open/repo'), ['show', tip + ':answer.txt']).trim() !== 'one two three')
        return simWorldFailure('Missing agy edit on the PR branch: ' + end.reason);

      const noop = await commitProof(join(root, 'noop'), false);
      ctx.recorder.event('fleet.unchanged', noop);
      if (noop.stage !== 'worktree-completed' || noop.status !== 'unchanged' || !noop.unchanged
        || noop.state !== 'done' || !noop.reported || !noop.delivered) return simWorldFailure('Empty commit prevented repair delivery: ' + JSON.stringify(noop));

      const spawn = await spawnProof(join(root, 'targets'));
      ctx.recorder.event('fleet.spawn', spawn);
      if (spawn.starts !== 0 || spawn.launched !== 1 || !spawn.stopped
        || spawn.refused[0] !== 'repair target #1 is CLOSED — nothing to repair'
        || spawn.refused[1] !== 'repair target #2 is MERGED — nothing to repair') return simWorldFailure('Unexpected PR launch: ' + JSON.stringify(spawn));
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Fleet repair proof failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}, {
  id: 'GOAL-LAND-REPAIR-48965-PROOF',
  title: 'Fleet repair delivers the edit and landing requires a matching green head',
  async run(ctx) {
    const result = await simWorldScenarios[0]!.run(ctx);
    if (!result.ok) return result;

    // Exercise the live decision function with in-memory receipts only.
    const head = 'b'.repeat(40);
    const old = 'a'.repeat(40);
    const focused = ['src/ux-sim/sim-world/supervisors/FLEET-BATCH-PR-REPAIR-NO-COMMIT.sim.test.ts'];
    const receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused };
    const facts: Facts = {
      pr: { number: 48965, head, state: 'OPEN', draft: false, base: 'main', author: 'fixture',
        title: 'Verify fleet repair delivery', files: ['src/ux-sim/sim-world/fleet/fleet-repair-no-commit.ts', ...focused] },
      receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null, security: [], landedBefore: false,
    };
    const stale = decide({ ...facts, receipt: { ...receipt, head: old }, olderReceiptHead: old }).cls;
    const conflict = decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } }).cls;
    const green = decide(facts).action;
    ctx.recorder.event('land.repair', { stale, conflict, green });
    return stale === 'stale-head' && conflict === 'merge-conflict' && green === 'land'
      ? { ok: true } : simWorldFailure(JSON.stringify({ stale, conflict, green }));
  },
}];
