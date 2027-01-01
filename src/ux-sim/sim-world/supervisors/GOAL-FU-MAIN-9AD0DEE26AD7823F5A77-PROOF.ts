import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { resolveBackend, runAgentMission, setAgentMissionTimingForTest } from '../../../agent-mission/driver.js';
import { runPtyControlLoop } from '../../../autopilot/pty-control-loop.js';
import type { PtyHandle } from '../../../pty-shell/registry.js';
import type { SimWorldScenario } from '../types.js';

function startChild(opts: { id?: string; kind?: string; nickname?: string; cmd: string; args?: string[]; workdir?: string; env?: Record<string, string> }): PtyHandle {
  const child = spawn(opts.cmd, opts.args ?? [], { cwd: opts.workdir, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = ''; let offset = 0;
  child.stdout.setEncoding('utf8').on('data', (text: string) => { output += text; });
  child.stderr.setEncoding('utf8').on('data', (text: string) => { output += text; });
  return {
    id: opts.id!, kind: opts.kind!, nickname: opts.nickname ?? 'fake-cli', accessMode: 'auto', pid: child.pid,
    get exitCode() { return child.exitCode; }, isAlive: () => child.exitCode === null && !child.killed,
    canWrite: () => child.stdin.writable,
    drainDelta: () => { const delta = output.slice(offset); offset = output.length; return delta; },
    renderScreen: async () => output, renderScreenPng: async () => null,
    write: (text: string) => { child.stdin.write(text.replace(/\r/g, '\n')); },
    kill: () => { child.kill('SIGTERM'); },
  } as unknown as PtyHandle;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-9AD0DEE26AD7823F5A77-PROOF',
  title: 'Four agent backends complete a grounded mission through the real control loop',
  async run(ctx) {
    const restore = setAgentMissionTimingForTest({ readyQuietMs: 20, pollMs: 5, keystrokeGapMs: 0 });
    const originalPath = process.env.PATH;
    const originalWorkspace = process.env.OPENCLAW_WORKSPACE_DIR;
    const keys = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENCLAW_API_KEY', 'HERMES_API_KEY'];
    const originalKeys = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const expected = {
      openclaw: ['chat'], hermes: [], codex: ['-m', 'fixture-model', '--yolo', '-c', 'check_for_update_on_startup=false'],
      claude: ['--dangerously-skip-permissions'],
    } as const;
    const grounded = 'Official docs: use the documented official account login before selecting the provider';
    try {
      for (const key of keys) process.env[key] = `test-only-${key}`;
      for (const cmd of ['openclaw', 'hermes', 'codex', 'claude'] as const) {
        const repo = join(ctx.universeRoot, cmd); const bin = join(repo, 'bin');
        mkdirSync(bin, { recursive: true });
        execFileSync('git', ['init', '-q'], { cwd: repo });
        execFileSync('git', ['config', 'user.name', 'Sim fixture'], { cwd: repo });
        execFileSync('git', ['config', 'user.email', 'sim@example.invalid'], { cwd: repo });
        writeFileSync(join(repo, 'README.md'), 'fixture\n');
        execFileSync('git', ['add', 'README.md'], { cwd: repo });
        execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: repo });
        const cli = join(repo, 'fake-cli.mjs'); const crawl = join(repo, 'crawl.mjs');
        const inputLog = join(repo, 'inputs'); const invocationLog = join(repo, 'invocation.json');
        writeFileSync(crawl, `console.log('---BEGIN_OMNI_CRAWL_JSON---' + JSON.stringify({results:[{engine:'fixture',summary:${JSON.stringify(grounded)}}]}) + '---END_OMNI_CRAWL_JSON---');\n`);
        writeFileSync(cli, `import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const workspace = ${JSON.stringify(cmd)} === 'openclaw' ? process.env.OPENCLAW_WORKSPACE_DIR ?? process.cwd() : process.cwd();
writeFileSync(${JSON.stringify(invocationLog)}, JSON.stringify({argv: process.argv.slice(2), workspace}));
console.log('Unknown ${cmd} setup: choose an account and provider');
for await (const input of createInterface({input: process.stdin})) {
  appendFileSync(${JSON.stringify(inputLog)}, input + '\\n');
  if (input.includes('.mission-context.md')) console.log(readFileSync('.mission-context.md', 'utf8'));
  else if (input.includes('Use documented official account login')) console.log('Provider connection complete');
  else if (input.includes('Confirm provider connection')) {
    mkdirSync(join(workspace, 'docs'), {recursive:true});
    writeFileSync(join(workspace, 'docs', 'fixture-result.md'), ${JSON.stringify(`${cmd} completed the identical smoke goal\n`)});
    console.log('MISSION-COMPLETE');
  } else console.log('Waiting for the controller');
}\n`);
        const launcher = join(bin, cmd);
        writeFileSync(launcher, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} "$@"\n`);
        chmodSync(launcher, 0o755);
        process.env.PATH = `${bin}${delimiter}${originalPath ?? ''}`;
        if (cmd === 'openclaw') process.env.OPENCLAW_WORKSPACE_DIR = join(ctx.universeRoot, 'other-workspace');
        else if (originalWorkspace === undefined) delete process.env.OPENCLAW_WORKSPACE_DIR;
        else process.env.OPENCLAW_WORKSPACE_DIR = originalWorkspace;
        const prompts: string[] = [];
        const result = await runAgentMission({
          mission: 'Connect through official provider setup, then print the backend smoke marker.', repo, branch: `fixture-${cmd}`,
          agent: resolveBackend(cmd), omniCrawlPath: crawl,
          evidence: { kind: 'doc', dirRel: 'docs', glob: /fixture-result/ }, memory: false, commit: false,
          screensDir: join(repo, 'screens'), resources: 'off',
        }, {
          createWorktree: (() => ({ path: repo, branch: `fixture-${cmd}`, base: 'HEAD' })) as never,
          recordWorktreeProvenance: () => {}, codexModel: () => 'fixture-model',
          codexHomePorts: { accounts: () => [], pace: () => ({}), hasLogin: () => false, home: () => repo },
          checkClaudeSubscription: (() => ({ ok: true, authMethod: 'subscription', apiProvider: null, reason: null })) as never,
          startPty: startChild as never,
          runControlLoop: (brain, deps, opts) => runPtyControlLoop(brain, {
            ...deps, settle: async () => new Promise(resolve => setTimeout(resolve, 10)),
            sleep: async () => new Promise(resolve => setTimeout(resolve, 5)),
          }, opts),
          controlStream: async messages => {
            const screen = String(messages.at(-1)?.content ?? ''); prompts.push(screen);
            if (screen.includes('MISSION-COMPLETE')) return '{"action":"verify","reason":"artifact emitted"}';
            if (screen.includes('Provider connection complete')) return '{"action":"send","text":"Confirm provider connection","reason":"continue"}';
            if (screen.includes(grounded)) return '{"action":"send","text":"Use documented official account login","reason":"grounded setup"}';
            return '{"action":"search","query":"official provider setup instructions"}';
          },
        });
        assert.equal(result.ok, true, `${cmd}: mission must succeed`);
        assert.equal(result.evidenceSatisfied, true);
        assert.equal(result.evidencePath, join(repo, 'docs', 'fixture-result.md'));
        assert.equal(readFileSync(result.evidencePath!, 'utf8'), `${cmd} completed the identical smoke goal\n`);
        const inputs = readFileSync(inputLog, 'utf8');
        assert.ok(inputs.includes('.mission-context.md'));
        assert.ok(inputs.includes('Use documented official account login'));
        assert.ok(inputs.includes('Confirm provider connection'));
        assert.ok(prompts.some(prompt => prompt.includes(grounded)));
        const invocation = JSON.parse(readFileSync(invocationLog, 'utf8')) as { argv: string[]; workspace: string };
        assert.deepEqual(invocation.argv.slice(0, expected[cmd].length), expected[cmd]);
        assert.equal(realpathSync(invocation.workspace), realpathSync(repo));
        ctx.recorder.event('agent-mission-complete', { backend: cmd, argv: invocation.argv, evidence: result.evidenceSatisfied, grounded: true });
      }
      return { ok: true };
    } finally {
      restore();
      if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
      if (originalWorkspace === undefined) delete process.env.OPENCLAW_WORKSPACE_DIR; else process.env.OPENCLAW_WORKSPACE_DIR = originalWorkspace;
      for (const key of keys) { if (originalKeys[key] === undefined) delete process.env[key]; else process.env[key] = originalKeys[key]; }
    }
  },
}];
