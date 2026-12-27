import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { writeSyntheticMissionLease } from '../worker/mission-env-lease.js';
import { Command } from 'commander';
import { createMissionOutStore, registerMissionOutCommand, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48506', title: 'A submitted final reply is progress without an output file',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'mission'); mkdirSync(root, { recursive: true });
    const store = createMissionOutStore(root);
    const mission = store.create({ agent: 'codex', prompt: 'Write a document', deliverable: 'document', cwd: root, outputPath: join(root, 'output.tmp'), targetOutputPath: join(root, 'output.md') });
    const bodies: string[] = [];
    let reply = '', errors = '';
    await runMissionOutWorker(root, mission.missionId, async attempt => {
      bodies.push(attempt.agent);
      const cli = new Command();
      registerMissionOutCommand(cli, { stateRoot: () => root, write: s => { reply += s; }, error: s => { errors += s; }, emit: () => {} });
      await cli.parseAsync(['mission', 'reply', '--mission', mission.missionId, '--done', '--json', 'the final answer'], { from: 'user' });
      return { code: 0, turns: 1 };
    }, { bodyOrder: first => [first, 'claude'] });
    const record = store.read(mission.missionId);
    const failures: string[] = [];
    if (errors || !reply.includes('accepted')) failures.push(`reply: expected accepted; observed ${JSON.stringify({ reply, errors })}`);
    if (record?.status !== 'completed' || record.result !== 'the final answer') failures.push(`final: expected completed and the final answer; observed ${JSON.stringify({ status: record?.status, result: record?.result, error: record?.error })}`);
    if (JSON.stringify(bodies) !== JSON.stringify(['codex']) || record?.tried?.[0]?.class !== 'completed') failures.push(`progress: expected one completed codex attempt; observed ${JSON.stringify({ bodies, tried: record?.tried })}`);
    // Real git progress and the worker's bounded policy order, with deterministic body processes.
    const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
    const rotation = async (name: string, secondCommits: boolean) => {
      const dir = join(ctx.universeRoot, name), work = join(dir, 'work'); mkdirSync(work, { recursive: true });
      const git = (...args: string[]) => spawnSync('git', args, { cwd: work, env: gitEnv, encoding: 'utf8' });
      git('init', '-q'); writeFileSync(join(work, 'README'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
      const s = createMissionOutStore(dir);
      const m = s.create({ agent: 'codex', prompt: 'fix and commit', deliverable: 'code', cwd: work, outputPath: join(dir, 'out.tmp'), targetOutputPath: join(dir, 'out') });
      const ran: string[] = [];
      await runMissionOutWorker(dir, m.missionId, async attempt => {
        ran.push(attempt.agent);
        if (attempt.agent === 'claude' && secondCommits) { writeFileSync(join(work, 'fix'), 'fixed'); git('add', '.'); git('commit', '-qm', 'fix'); writeFileSync(attempt.outputPath, 'fixed'); }
        return { code: 0, turns: 1 };
      }, { bodyOrder: first => [first, 'claude'] });
      const r = s.read(m.missionId);
      return { ran, status: r?.status, tried: r?.tried?.map(t => `${t.body}:${t.class}`), commits: Number(git('rev-list', '--count', 'HEAD').stdout.trim()) - 1 };
    };
    const rotated = await rotation('rotate', true);
    if (JSON.stringify(rotated) !== JSON.stringify({ ran: ['codex', 'claude'], status: 'completed', tried: ['codex:no-progress', 'claude:completed'], commits: 1 })) failures.push(`rotation: expected no-progress codex then completed claude with one commit; observed ${JSON.stringify(rotated)}`);
    const exhausted = await rotation('exhaust', false);
    if (JSON.stringify(exhausted) !== JSON.stringify({ ran: ['codex', 'claude'], status: 'failed', tried: ['codex:no-progress', 'claude:no-progress'], commits: 0 })) failures.push(`exhaustion: expected two no-progress attempts then failed with zero commits; observed ${JSON.stringify(exhausted)}`);
    // The shipped run command launches a separate worker and our explicitly chosen fake codex.
    const cliRoot = join(ctx.universeRoot, 'cli'), bin = join(cliRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(cliRoot, 'codex-team'), { recursive: true });
    writeSyntheticMissionLease(cliRoot, 'codex', { expiresAt: Date.now() + 300_000 });
    writeFileSync(join(cliRoot, 'codex-team', 'auth.json'), '{}');
    const entry = resolve(import.meta.dir, '../../../../bin/elanous.mjs');
    const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
    writeFileSync(join(bin, 'codex'), `#!/bin/sh\nprompt=$(cat)\nmission_id=$(printf '%s\\n' "$prompt" | sed -n 's/.*mission reply --mission \\([0-9a-f-][0-9a-f-]*\\).*/\\1/p' | head -1)\nprintf '%s' "$mission_id" > ${quote(join(cliRoot, 'fake-ran'))}\nexec ${quote(process.execPath)} ${quote(entry)} --config-dir ${quote(cliRoot)} mission reply --mission "$mission_id" --done 'the final answer'\n`, { mode: 0o755 });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(cliRoot, 'home'), ELANOUS_CONFIG_DIR: join(cliRoot, 'config'), ELANOUS_STATE_DIR: cliRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', NODE_ENV: 'production', PATH: `${bin}:${process.env.PATH ?? ''}`, ELANOUS_FAST_ROUTER: '0', ELANOUS_NEXUS_URL: 'file:///mission-test-no-nexus', ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_CODEX_ACCOUNT_HOME: join(cliRoot, 'codex-team'), CODEX_HOME: undefined, LLM_ACCOUNT_POLICY_PACK: undefined };
    const launched = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveRun, reject) => {
      const child = spawnElanous(['mission', 'run', '--agent', 'codex', '--deliverable', 'document', '--prompt', 'Write a short document', '--out', join(cliRoot, 'result.md'), '--workdir', cliRoot, '--json'], { stateDir: cliRoot, bin: entry, cwd: cliRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
      if (!child.stdout || !child.stderr) { child.kill(); reject(new Error('mission process output pipes unavailable')); return; }
      let stdout = '', stderr = ''; child.stdout.on('data', b => { stdout += b; }); child.stderr.on('data', b => { stderr += b; });
      child.once('error', reject); child.once('close', code => resolveRun({ code, stdout, stderr }));
    });
    let cliId = '';
    try { cliId = JSON.parse(launched.stdout).missionId ?? ''; } catch { /* reported below */ }
    if (launched.code !== 0 || !cliId) failures.push(`run-door: expected mission id; observed ${JSON.stringify(launched)}`);
    if (cliId) {
      const cliStore = createMissionOutStore(cliRoot);
      let observed = cliStore.read(cliId);
      const deadline = Date.now() + 60_000;
      while (observed?.status === 'running' && Date.now() < deadline) { await Bun.sleep(100); observed = cliStore.read(cliId); }
      if (observed?.status !== 'completed' || observed.result !== 'the final answer') failures.push(`run-door: expected completed with the final answer; observed ${JSON.stringify({ status: observed?.status, result: observed?.result, error: observed?.error, tried: observed?.tried })}`);
      const { existsSync, readFileSync } = await import('node:fs');
      const marker = join(cliRoot, 'fake-ran');
      if (!existsSync(marker) || readFileSync(marker, 'utf8') !== cliId) failures.push(`run-body: expected chosen fake codex for ${cliId}; observed ${existsSync(marker) ? readFileSync(marker, 'utf8') : 'not launched'}`);
    }
    if (failures.length) return { ok: false, diff: failures.join('\u2028') };
    return { ok: true };
  },
}];
