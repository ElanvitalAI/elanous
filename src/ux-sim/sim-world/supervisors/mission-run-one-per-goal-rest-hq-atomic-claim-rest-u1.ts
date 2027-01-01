// Two independent server checkouts use the real mission CLI admission; only the HQ snapshot and worker are faked.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { liveRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { hqMissionClaim } from '../../../agent-mission/hq-mission-claim.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as priorScenarios } from './mission-run-one-per-goal-rest-hq-atomic-claim-rest-e1.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-RUN-ONE-PER-GOAL-REST-HQ-ATOMIC-CLAIM-REST-U1',
  title: 'Independent servers must not start the same mission',
  async run(ctx) {
    const prior = await priorScenarios[0]!.run(ctx);
    if (!prior.ok) return prior;
    ctx.recorder.event('prior-admission-pinned', { passed: true });
    const root = join(ctx.universeRoot, 'servers');
    mkdirSync(root, { recursive: true });
    const marker = join(root, 'starts');
    const policy = liveRelayPolicy().policy;
    const handler = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'sim-token',
      tailnetPeer: request => `sim-server-${new URL(request.url).port}`, refOf: () => null, provider: () => { throw new Error('not a brain turn'); },
      endSession: () => 0, record: () => {}, missionClaim: (peer, body) => hqMissionClaim(join(root, 'hq', 'claims.sqlite'), peer, body) });
    const servers = [0, 1].map(() => Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: handler.handle }));
    const proof = { kind: 'sim', ref: 'supervisors/MISSION-RUN-ONE-PER-GOAL-REST-HQ-ATOMIC-CLAIM-REST-U1', status: 'exists' } as const;
    const prompt = contractDocumentBlock({ contract: 'goal-contract@1', goal: 'SYNTHETIC-GOAL', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'Run one mission', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'existing admission', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Start a mission', proof }] });
    const modulePath = join(process.cwd(), 'src/agent-mission/mission-out.ts');
    const script = `
      import { Command } from 'commander';
      import { appendFileSync } from 'node:fs';
      import { registerMissionOutCommand } from ${JSON.stringify(modulePath)};
      const [root, prompt, marker] = process.argv.slice(1);
      const program = new Command(); let output = '';
      registerMissionOutCommand(program, { stateRoot: () => root, write: s => { output += s; }, error: () => {},
        hqBranchSnapshot: () => ({ text: '', host: root }), resolveNexusUrl: () => null,
        startWorker: () => { appendFileSync(marker, 'started\\n'); return process.pid; } });
      await program.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'acp-hq-relay', '--prompt', prompt,
        '--workdir', root, '--out', root + '/answer.md', '--json']);
      process.stdout.write(output); process.exitCode = 0;
    `;
    try {
      const dirs = ['a', 'b'].map(name => {
        const dir = join(root, name); mkdirSync(dir, { recursive: true });
        const init = spawnSync('git', ['init', '-q', '-b', 'fleet/synthetic', dir], { encoding: 'utf8' });
        assert.equal(init.status, 0, `git init: ${init.stderr}`);
        return dir;
      });
      const children = dirs.map((dir, index) => Bun.spawn([process.execPath, '-e', script, dir, prompt, marker], {
        stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_HQ_CONDUCTOR_DIR: join(root, 'hq'), ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${servers[index]!.port}`, ELANOUS_BRAIN_RELAY_TOKEN: 'sim-token', ELANOUS_KEEP_ENV_KEYS: '1' },
      }));
      const results = await Promise.all(children.map(async child => {
        const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        assert.equal(code, 0, `launcher failed: ${stderr}`);
        return JSON.parse(stdout);
      }));
      const starts = existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').length : 0;
      ctx.recorder.event('independent-server-launches', { starts, results });
      const accepted = results.filter(r => r.status === 'running').length;
      assert.equal(accepted, 1, `exactly one server admits the goal and branch; observed ${accepted}, workers ${starts}, results ${JSON.stringify(results)}`);
      assert.equal(results.filter(r => r.refused === true).length, 1, 'the other server refuses');
      assert.equal(starts, 1, 'only one worker launches');
      // The fake worker is the launcher process itself. It has exited without
      // completing the record or releasing HQ admission: retry from its host.
      const winner = results.findIndex(r => r.status === 'running');
      const retry = Bun.spawn([process.execPath, '-e', script, dirs[winner]!, prompt, marker], {
        stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_HQ_CONDUCTOR_DIR: join(root, 'hq'), ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${servers[winner]!.port}`, ELANOUS_BRAIN_RELAY_TOKEN: 'sim-token', ELANOUS_KEEP_ENV_KEYS: '1' },
      });
      const [retryOut, retryErr, retryCode] = await Promise.all([new Response(retry.stdout).text(), new Response(retry.stderr).text(), retry.exited]);
      assert.equal(retryCode, 0, `retry launcher failed: ${retryErr}`);
      const recovered = JSON.parse(retryOut);
      assert.equal(recovered.status, 'running', `dead owner's claim is recovered: ${retryOut}`);
      assert.notEqual(recovered.missionId, results[winner].missionId, 'retry is a new mission');
      assert.equal(readFileSync(marker, 'utf8').trim().split('\n').length, 2, 'one worker starts after recovery');
      const livePrompt = prompt.replace('SYNTHETIC-GOAL', 'LIVE-GOAL');
      assert.notEqual(livePrompt, prompt);
      const env = { ...process.env, ELANOUS_HQ_CONDUCTOR_DIR: join(root, 'hq'), ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${servers[0]!.port}`, ELANOUS_BRAIN_RELAY_TOKEN: 'sim-token', ELANOUS_KEEP_ENV_KEYS: '1' };
      const liveScript = script.replace('process.stdout.write(output); process.exitCode = 0;', "appendFileSync(marker + '.ready', '1'); process.stdout.write(output); await Bun.sleep(30000); process.exitCode = 0;");
      assert.notEqual(liveScript, script);
      const live = Bun.spawn([process.execPath, '-e', liveScript, dirs[0]!, livePrompt, marker], { stdout: 'pipe', stderr: 'pipe', env });
      try {
        for (let i = 0; i < 1000 && !existsSync(marker + '.ready'); i++) await Bun.sleep(10);
        assert.equal(existsSync(marker + '.ready'), true, 'live worker is ready');
        const contender = Bun.spawn([process.execPath, '-e', script, dirs[0]!, livePrompt, marker], { stdout: 'pipe', stderr: 'pipe', env });
        const [out, err, code] = await Promise.all([new Response(contender.stdout).text(), new Response(contender.stderr).text(), contender.exited]);
        assert.equal(code, 0, `live contender failed: ${err}`);
        assert.equal(JSON.parse(out).refused, true, 'live owner is never recovered');
        assert.equal(readFileSync(marker, 'utf8').trim().split('\n').length, 3, 'live contender starts no worker');
      } finally { live.kill(); await live.exited; }

      // Main's prompt-file identity must survive the HQ admission path and reject a duplicate before claiming.
      const fileRoot = join(root, 'file-goal');
      mkdirSync(fileRoot, { recursive: true });
      const initFile = spawnSync('git', ['init', '-q', '-b', 'fleet/synthetic', fileRoot], { encoding: 'utf8' });
      assert.equal(initFile.status, 0, `git init: ${initFile.stderr}`);
      const filePrompt = prompt.replace('SYNTHETIC-GOAL', 'FILE-GOAL');
      const promptFile = join(fileRoot, 'goal.md');
      writeFileSync(promptFile, filePrompt);
      const fileMarker = join(root, 'file-starts');
      const fileScript = script.replace("'--prompt', prompt", "'--prompt-file', prompt");
      assert.notEqual(fileScript, script);
      const launchFile = async () => {
        const child = Bun.spawn([process.execPath, '-e', fileScript, fileRoot, promptFile, fileMarker], { stdout: 'pipe', stderr: 'pipe', env });
        const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        assert.equal(code, 0, `file launcher failed: ${err}`);
        return JSON.parse(out);
      };
      const fileFirst = await launchFile();
      assert.equal(fileFirst.status, 'running', 'file goal starts');
      const fileRecord = JSON.parse(readFileSync(join(fileRoot, 'agent-missions', `${fileFirst.missionId}.json`), 'utf8'));
      assert.equal(fileRecord.goalContent, filePrompt, 'original goal content is kept');
      assert.equal(fileRecord.goalFileDigest, '0f27c0a5fde14403709a360463b5321a8bcb9f2cb2b673ac0bf682fc74ab07eb', 'file digest is kept');
      assert.deepEqual(fileRecord.hqClaim, { goal: 'FILE-GOAL', branch: 'fleet/synthetic' }, 'HQ ownership is recorded');
      const fileAgain = await launchFile();
      assert.equal(fileAgain.refused, true, 'same goal file is refused');
      assert.equal(fileAgain.missionId, fileFirst.missionId, 'file refusal names the first mission');
      assert.equal(fileAgain.reason, 'A mission with this goal is already running');
      assert.equal(readFileSync(fileMarker, 'utf8').trim().split('\n').length, 1, 'duplicate file starts no worker');
      const claims = new Database(join(root, 'hq', 'claims.sqlite'), { readonly: true });
      try {
        const held = claims.query('SELECT mission FROM claims WHERE goal = ? AND branch = ?').get('FILE-GOAL', 'fleet/synthetic');
        assert.deepEqual(held, { mission: fileFirst.missionId }, 'duplicate leaves the first HQ claim intact');
      } finally { claims.close(); }
      ctx.recorder.event('file-goal-and-hq-admission', { refused: true, retained: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), String(error)); }
    finally { await Promise.all(servers.map(server => server.stop(true))); }
  },
}];
