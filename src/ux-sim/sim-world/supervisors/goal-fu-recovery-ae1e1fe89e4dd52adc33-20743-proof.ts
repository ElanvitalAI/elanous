// A diverged worker main must not charge pre-existing HQ history to a new gate run.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gateChangedFiles, resolveGateComparisonBase } from '../../../self-implement/seams.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-AE1E1FE89E4DD52ADC33-20743-PROOF',
  title: 'Gate scope excludes diverged worker history',
  async run(ctx) {
    const repo = mkdtempSync(join(ctx.universeRoot, 'gate-diverged-'));
    // The kernel universe name contains @, which the shipment path validator rejects.
    const missionRoot = mkdtempSync(join(tmpdir(), 'relay-gate-proof-'));
    try {
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main');
      writeFileSync(join(repo, 'base.txt'), 'base\n');
      git('add', '.'); git('commit', '-qm', 'common');
      git('switch', '-qc', 'worker-main');
      writeFileSync(join(repo, 'worker.txt'), 'worker\n');
      git('add', '.'); git('commit', '-qm', 'worker divergence');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      git('switch', '-q', 'main');
      writeFileSync(join(repo, 'landed.test.ts'), 'old history\n');
      git('add', '.'); git('commit', '-qm', 'HQ base');
      const base = git('rev-parse', 'HEAD');
      git('switch', '-qc', 'body');
      writeFileSync(join(repo, 'change.txt'), 'new work\n');
      git('add', '.'); git('commit', '-qm', 'body commit');
      const chosen = resolveGateComparisonBase(repo, base);
      const result = gateChangedFiles(repo, chosen.ref);
      // The fake brain runs the real worktree and gate, then commits only if the gate passed.
      // Run it in a child to isolate cwd and worktree state inside the disposable universe.
      const launch = join(missionRoot, 'launch');
      mkdirSync(join(launch, 'src'), { recursive: true });
      const at = (...args: string[]) => execFileSync('git', ['-C', launch, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
      at('init', '-q', '-b', 'main');
      writeFileSync(join(launch, 'src/common.txt'), 'common\n');
      at('add', '.'); at('commit', '-qm', 'common');
      at('switch', '-qc', 'worker-main');
      writeFileSync(join(launch, 'worker.txt'), 'worker\n');
      at('add', '.'); at('commit', '-qm', 'worker divergence');
      at('update-ref', 'refs/remotes/origin/main', 'HEAD');
      at('switch', '-q', 'main');
      // This pre-existing failing test is deliberately not the body's work.
      writeFileSync(join(launch, 'src/old.test.js'), "import { test, expect } from 'bun:test'; test('old history', () => expect(false).toBe(true));\n");
      at('add', '.'); at('commit', '-qm', 'HQ base');
      const missionBase = at('rev-parse', 'HEAD');
      at('switch', '-qc', 'mission');
      const driver = join(missionRoot, 'gate-driver.ts');
      const seamsUrl = new URL('../../../self-implement/seams.ts', import.meta.url).href;
      writeFileSync(driver, `import { defaultSeams } from ${JSON.stringify(seamsUrl)};\nimport { writeFileSync } from 'node:fs';\nimport { join } from 'node:path';\nconst seams = defaultSeams();\nconst wt = await seams.createWorktree({ branch: 'sim/gate-body', base: ${JSON.stringify(missionBase)}, runId: 'sim-gate-body' });\nwriteFileSync(join(wt.path, 'src/new.test.js'), \"import { test, expect } from 'bun:test'; test('mission work', () => expect(2 + 2).toBe(4));\\n\");\nconst gate = await seams.gate(wt.path, { runId: 'sim-gate-body' });\nconsole.log(JSON.stringify({ path: wt.path, base: wt.resolvedBase, gate }));\nif (!gate.passed || !gate.testStepExecuted) process.exitCode = 1;\n`);
      const store = createMissionOutStore(missionRoot);
      const record = store.create({ agent: 'acp-hq-relay', cwd: launch, prompt: 'Implement and verify the mission change, then commit.', outputPath: join(missionRoot, 'internal'), targetOutputPath: join(missionRoot, 'result') });
      const policy = { ...RELAY_OFF, enabled: true, order: ['claude'], backends: { claude: { id: 'claude', route: 'claude', payer: 'claude-code', maxSessions: 1, enabled: true } } };
      let turns = 0; let shippedHead = '';
      const fetchRelay = (async (input, init) => {
        if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
        const request = JSON.parse(String(init?.body));
        if (String(input).endsWith('/ship-mission')) {
          shippedHead = request.expectedHead;
          return Response.json({ head: shippedHead, url: 'https://github.example/owner/repo/pull/17' });
        }
        turns++;
        const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(driver)} > ${JSON.stringify(join(missionRoot, 'gate.json'))} && cp "$(git worktree list --porcelain | sed -n 's/^worktree //p' | tail -1)/src/new.test.js" src/new.test.js && git add src/new.test.js && git -c user.email=sim@example.invalid -c user.name=Sim commit -qm 'verified work'`;
        const toolFailed = request.messages.some((message: { content?: Array<{ type?: string; isError?: boolean }> }) => Array.isArray(message.content) && message.content.some(part => part.type === 'tool_result' && part.isError));
        const event = turns === 1 ? { type: 'tool_call', id: 'work', name: 'RunShell', args: { command } } : { type: 'text', delta: toolFailed ? 'The gate failed; no commit was made.' : 'Verified and committed the change.' };
        return new Response([JSON.stringify({ admitted: { ref: 'claude:sim' } }), JSON.stringify({ event }), JSON.stringify({ done: true })].join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
      }) as typeof fetch;
      await runMissionOutWorker(missionRoot, record.missionId, undefined, { relay: { env: { PATH: process.env.PATH, HOME: missionRoot, ELANOUS_STATE_DIR: missionRoot, ELANOUS_STATE_DIR_SOURCE: 'test', ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_MISSION_RELAY_HOST: 'sim' }, slotsDir: join(missionRoot, 'slots'), relayPolicy: policy, relay: { url: () => 'http://hq.invalid', token: () => 'sim', fetch: fetchRelay } } });
      const end = store.read(record.missionId);
      assert.equal(end?.status, 'completed', JSON.stringify(end));
      assert.equal(turns, 2);
      assert.equal(shippedHead, at('rev-parse', 'HEAD'));
      assert.equal(at('show', 'HEAD:src/new.test.js').includes('mission work'), true);
      assert.equal(existsSync(join(missionRoot, 'gate.json')), true);
      const measured = JSON.parse(readFileSync(join(missionRoot, 'gate.json'), 'utf8'));
      assert.equal(measured.base, missionBase);
      assert.equal(measured.gate.passed, true);
      assert.equal(measured.gate.testStepExecuted, true);
      assert.equal(measured.gate.comparisonBase, missionBase);
      assert.equal(measured.gate.log.includes('[test] PASS bun test src/new.test.js'), true);
      assert.equal(measured.gate.log.includes('old.test.js'), false);
      assert.equal('source' in chosen ? chosen.source : null, 'worktree-base');
      assert.deepEqual(result.files, ['change.txt']);
      assert.equal(result.comparisonBaseStatus, 'tracked-changes');
      ctx.recorder.event('gate-scope', { source: 'source' in chosen ? chosen.source : null, files: result.files });
      ctx.recorder.event('mission-gate', { status: end?.status, shipped: Boolean(shippedHead), gatePassed: measured.gate.passed });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: String(error), diff: String(error) };
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(missionRoot, { recursive: true, force: true });
    }
  },
}];
