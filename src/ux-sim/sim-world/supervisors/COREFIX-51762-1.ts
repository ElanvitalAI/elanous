// COREFIX-51762-1: proves fleet-ta runs a real code-slice executor in the Pod and hands the branch + CODE_RECEIPT + answeredBy to the captain.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { loadBatchBodyKinds } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

const tree = join(import.meta.dir, '../../../..');
const identity = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
const runGit = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...identity }, stdio: ['ignore', 'pipe', 'pipe'] });

const world = (k8sFile: string, origin: string, binDir: string) => `
import { spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import * as batch from '${tree}/src/worker/fleet-batch.ts';
import * as hq from '${tree}/src/worker/fleet-hq.ts';
import * as supply from '${tree}/src/kit/brain-supply/live.ts';
import * as ta from '${tree}/src/worker/fleet-ta.ts';
import { testFakeLlmProvider } from '${tree}/src/ux-sim/fake-llm.ts';

spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: null, remote: () => false });
spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'sim', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 49152 });
const port = supply.liveBrainSupplyPort();
spyOn(supply, 'liveBrainSupplyPort').mockReturnValue({ ...port, resolve: name => ({ name, model: 'sim-model', provider: 'sim-maker', billing: 'subscription' }),
  seed: b => ({ ELANOUS_LLM_MODEL: b.model, ELANOUS_LLM_PROVIDER: 'grok' }), ping: async () => ({ ok: true, toolCalls: 1 }) });

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' } }).trim();

const fakeAnswer = testFakeLlmProvider.streamChat;
Object.assign(testFakeLlmProvider, {
  name: 'sim-maker',
  defaultModel: 'sim-model',
  async *streamChat(...args) {
    const artifacts = process.env.ELANOUS_ELAN_ARTIFACTS;
    if (artifacts && existsSync(join(process.cwd(), '.git')) && !existsSync(join(artifacts, 'code-deliverable.json'))) {
      const branch = git(process.cwd(), 'branch', '--show-current');
      const base = git(process.cwd(), 'rev-parse', 'HEAD');
      writeFileSync(join(process.cwd(), 'part'), 'done\\n');
      git(process.cwd(), 'commit', '-qam', 'part');
      const head = git(process.cwd(), 'rev-parse', 'HEAD');
      writeFileSync(join(artifacts, 'code-deliverable.json'), JSON.stringify({
        kind: 'CODE', branch, base, head, files: ['part'],
        tests: { head, command: 'grep done part', exitCode: 0, receipt: '1' },
      }));
    }
    yield* fakeAnswer.apply(this, args);
  },
});

const readK8s = () => existsSync('${k8sFile}') ? JSON.parse(readFileSync('${k8sFile}', 'utf8')) : { launched: 0, jobs: {}, pods: {} };
const writeK8s = (s) => writeFileSync('${k8sFile}', JSON.stringify(s));
const chunk = (p, c) => 'ELANOUS_POD_ARTIFACT ' + Buffer.from(p, 'utf8').toString('base64url') + ' 1/1 ' + gzipSync(c).toString('base64');
const collectOutbox = (dir, rootDir = dir) => {
  if (!existsSync(dir)) return [];
  const lines = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) lines.push(...collectOutbox(full, rootDir));
    else lines.push(chunk(relative(rootDir, full).replace(/\\\\/g, '/'), readFileSync(full)));
  }
  return lines;
};

spyOn(ta.taPodBoundary, 'kubectl').mockImplementation((args, input) => {
  const state = readK8s();
  if (args[0] === 'apply' && input) {
    const doc = JSON.parse(input);
    if (doc.kind === 'Job') {
      const name = doc.metadata.name, launch = doc.metadata.labels?.['elanous.launch'] ?? name;
      const script = (doc.spec?.template?.spec?.containers?.[0]?.args ?? []).join('\\n');
      const setMatch = /\\n(set -- [\\s\\S]*?\\n"\\$@")\\n/.exec(script);
      const baseMatch = /git checkout -q ([0-9a-f]{40})/.exec(script);
      const podDir = mkdtempSync(join(tmpdir(), 'corefix-51762-pod-'));
      let rc = 1;
      let logs = '';
      try {
        const podHome = join(podDir, 'home'), podRepo = join(podDir, 'repo');
        mkdirSync(join(podHome, 'outbox'), { recursive: true });
        execFileSync('git', ['clone', '-q', '${origin}', podRepo], { encoding: 'utf8' });
        if (baseMatch) git(podRepo, 'checkout', '-q', baseMatch[1]);
        git(podRepo, 'config', 'user.name', 'sim');
        git(podRepo, 'config', 'user.email', 'sim@example.invalid');
        if (setMatch) {
          const kept = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:ELANOUS_|FLEET_|GIT_|GH_|GITHUB_)/.test(k)));
          try {
            logs += execFileSync('bash', ['-c', setMatch[1]], {
              cwd: podRepo,
              encoding: 'utf8',
              env: { ...kept, HOME: podHome, PATH: '${binDir}:' + (process.env.PATH ?? ''), GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' },
            });
            rc = 0;
          } catch (e) {
            rc = typeof e.status === 'number' ? e.status : 1;
            logs += (e.stdout ?? '') + (e.stderr ?? '');
          }
        }
        const artifactLines = collectOutbox(join(podHome, 'outbox'));
        logs = [logs, ...artifactLines, '__ELANOUS_POD_DONE__ ' + launch + ' rc=' + rc].filter(Boolean).join('\\n') + '\\n';
      } finally { rmSync(podDir, { recursive: true, force: true }); }
      state.launched += 1; state.jobs[name] = { launch, logs, rc }; state.pods[name + '-pod'] = { job: name };
      writeK8s(state);
    }
    return { status: 0, stdout: 'created', stderr: '' };
  }
  if (args[0] === '-n' && args[2] === 'get' && args[3] === 'job') { const j = state.jobs[args[4]]; return j ? { status: 0, stdout: j.rc === 0 ? 'Complete' : 'Failed', stderr: '' } : { status: 1, stdout: '', stderr: 'not found' }; }
  if (args[0] === '-n' && args[2] === 'logs') { const j = state.jobs[args[3].replace(/^job\\//, '')]; return j ? { status: 0, stdout: j.logs, stderr: '' } : { status: 1, stdout: '', stderr: 'not found' }; }
  if (args[0] === '-n' && args[2] === 'delete' && args[3] === 'job') {
    const toDel = args[4] === '-l' ? Object.keys(state.jobs).filter(k => args[5]?.includes(k)) : [args[4]];
    for (const n of toDel) { delete state.jobs[n]; for (const [p, v] of Object.entries(state.pods)) { if (v.job === n) delete state.pods[p]; } }
    writeK8s(state); return { status: 0, stdout: 'deleted', stderr: '' };
  }
  return { status: 0, stdout: '', stderr: '' };
});
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51762-1',
  title: 'fleet-ta runs a real code-slice executor in the Pod and hands the branch, CODE_RECEIPT, and answeredBy to the captain',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'corefix-1'), home = join(root, 'home'), binDir = join(root, 'bin'), origin = join(root, 'origin.git'), captain = join(root, 'captain'), k8sFile = join(root, 'k8s-state.json');
    for (const dir of [home, binDir, origin, join(root, 'config'), join(root, 'state')]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(root, 'config/config.json'), JSON.stringify({ onboarding: { completed: true, ready: true }, llm: { provider: 'grok', model: 'sim-model' } }));
    writeFileSync(join(root, 'state/config.json'), JSON.stringify({ onboarding: { completed: true, ready: true }, llm: { provider: 'grok', model: 'sim-model' } }));
    const git = runGit;
    git(origin, ['init', '-q', '--bare', '-b', 'main']); git(root, ['clone', '-q', origin, captain]);
    writeFileSync(join(captain, 'part'), 'base\n'); git(captain, ['add', '.']); git(captain, ['commit', '-qm', 'base']); git(captain, ['push', '-q', 'origin', 'HEAD:main']);
    git(root, ['clone', '-q', origin, join(home, 'fleet-repo')]);
    const base = git(captain, ['rev-parse', 'HEAD']).trim(), preload = join(root, 'world.ts');
    writeFileSync(preload, world(k8sFile, origin, `${binDir}:${dirname(process.execPath)}`));
    writeFileSync(join(root, 'command.ts'), `import { spawnElanous } from '${tree}/src/instance/spawn-elanous.ts';
const child = spawnElanous(['--config-dir', '${root}/config', '--test=${root}/state', ...process.argv.slice(2)], { stateDir: '${root}/state', stdio: 'inherit', env: { ...process.env, BUN_OPTIONS: '--preload ${preload}' } });
process.on('SIGINT', () => child.kill('SIGINT')); child.on('close', code => process.exit(code ?? 1));\n`);
    for (const binName of ['eln', 'elanous']) {
      const target = join(binDir, binName);
      writeFileSync(target, `#!/bin/sh\nexec "${process.execPath}" "${root}/command.ts" "$@"\n`);
      chmodSync(target, 0o755);
    }

    const kept = Object.entries(process.env).filter(([key]) => !/^(?:ELANOUS_|FLEET_|GIT_|GH_|GITHUB_)/.test(key));
    let answer = '', said = '';
    const start = captainCodeStart(async () => { throw Error('Unexpected local body'); }, {
      code: () => true, source: () => ({ branch: 'OP/corefix-1', base }), localHost: 'captain', sleep: async () => {},
      git: args => { try { return git(captain, args); } catch { git(captain, ['fetch', '-q', 'origin']); return git(captain, args); } },
      room: () => ({ slots: { worker: 1 }, skipped: [] }),
      remote: liveBatchRemote(origin, 120_000, { exec: argv => {
        const child = spawn('bash', ['-c', argv.at(-1)!.replace('bash -lc', 'bash -c')], { stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...Object.fromEntries(kept), ...identity, HOME: home, PATH: `${binDir}:${dirname(process.execPath)}:${process.env.PATH}` } as unknown as NodeJS.ProcessEnv });
        child.stdout.on('data', c => { answer += c; }); child.stderr.on('data', c => { said += c; }); return child;
      } }, { bodyKinds: await loadBatchBodyKinds(), implementBase: base, runId: 'corefix-1' }),
    });
    const goal = `Write done in the file part.\nUnion door: make. Work from ${base}. Never open or merge a PR.`;
    writeFileSync(k8sFile, JSON.stringify({ launched: 0, jobs: {}, pods: {} }));
    const handle = await start({ organ: 'door', lease: 'ta-corefix-1', role: 'make', template: 'dev-mission', lane: null, goal, brain: { model: 'sim-model' } as never,
      units: [{ id: 'make-ta', goal, role: 'make', files: ['part'], verb: 'make', deliverable: 'code', base, body: 'ta', expectedRamMb: 16384, timeoutMin: 5 }] });
    assert.ok(!('refused' in handle), JSON.stringify(handle));
    const end = await handle.done;
    const k8s = JSON.parse(readFileSync(k8sFile, 'utf8'));
    assert.equal(end.verdict, 'done', `${end.reason}\n${said.slice(-2000)}`);
    assert.equal(JSON.parse(answer.slice(answer.indexOf('{'))).envelopes[0].measurement.driver, 'ta');
    assert.equal(end.selectedBrain, 'sim-model');
    assert.equal(end.brainMeasured, true);
    assert.equal(end.left, 0);
    assert.equal(git(origin, ['show', `${handle.branch}:part`]), 'done\n');
    assert.equal(k8s.launched, 1);
    assert.equal(Object.keys(k8s.jobs).length, 0);
    assert.equal(Object.keys(k8s.pods).length, 0);
    ctx.recorder.event('corefix.51762.1', { end, launched: k8s.launched });
    return { ok: true };
  },
}];
