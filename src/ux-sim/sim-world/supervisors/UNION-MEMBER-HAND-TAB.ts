// UNION-MEMBER-HAND-TAB: a hand member hands back a code slice on its own branch, with receipt and brain, through the real
// `eln fleet batch --kind hand` door. Mac uses a fleet-only tab (never a person's tab); spot/fixed server uses a screenless
// resident process. Remaining tabs = 0 and remaining folders = 0.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { codeSliceBody, loadHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { loadBatchBodyKinds } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

const tree = join(import.meta.dir, '../../../..');
const identity = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };

const buildWorld = (mode: 'mac' | 'spot', elsLogPath: string) => `
import { spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as batch from '${tree}/src/worker/fleet-batch.ts';
import * as hq from '${tree}/src/worker/fleet-hq.ts';
import * as supply from '${tree}/src/kit/brain-supply/live.ts';
import * as child from '${tree}/src/worker/fleet-child-harness.ts';
import * as handMod from '${tree}/src/worker/fleet-hand.ts';

spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: null, remote: () => false });
spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'sim', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 49152 });
const port = supply.liveBrainSupplyPort();
spyOn(supply, 'liveBrainSupplyPort').mockReturnValue({
  ...port,
  resolve: name => ({ name, model: 'sim-model', provider: 'sim-maker', billing: 'subscription' }),
  seed: b => ({ ELANOUS_LLM_MODEL: b.model, ELANOUS_LLM_PROVIDER: 'sim-maker' }),
  ping: async () => ({ ok: true, toolCalls: 1 }),
});

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const doSliceWork = (cwd, artifacts) => {
  const branch = git(cwd, 'branch', '--show-current');
  const base = git(cwd, 'rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'part'), 'done\\n');
  git(cwd, 'commit', '-qam', 'part');
  git(cwd, 'push', '-q', 'origin', 'HEAD:refs/heads/' + branch);
  const head = git(cwd, 'rev-parse', 'HEAD');
  writeFileSync(join(artifacts, 'code-deliverable.json'), JSON.stringify({
    kind: 'CODE', branch, base, head, files: ['part'],
    tests: { head, command: 'grep done part', exitCode: 0, receipt: '1' },
  }));
};

const options = { rulesGatePolicy: null, afterDone: null, salvagePushPolicy: null };
const realHandSlice = handMod.createHandSliceFleetDriver;
if (typeof realHandSlice === 'function') {
  const panes = new Map();
  let nextPane = 0;
  spyOn(handMod, 'createHandSliceFleetDriver').mockImplementation(() => realHandSlice(child.realChildHarnessHost, options, {
    platform: ${mode === 'mac' ? "'darwin'" : "'linux'"},
    pollMs: 10,
    els: async req => {
      appendFileSync('${elsLogPath}', JSON.stringify(req) + '\\n');
      if (req.op === 'new') {
        const pane = 'fleet-pane-' + (++nextPane);
        panes.set(pane, { ws: req.ws, cwd: req.cwd, workdir: req.workdir, done: false });
        return { exitCode: 0, message: JSON.stringify({ pane }) };
      }
      if (req.op === 'do') {
        const p = panes.get(req.pane);
        if (!p) return { exitCode: 1, message: 'unknown pane' };
        doSliceWork(p.cwd, p.workdir.body.artifactsDir);
        p.done = true;
        return { exitCode: 0, message: 'ok' };
      }
      if (req.op === 'read') {
        const p = panes.get(req.pane);
        if (!p) return { exitCode: 1, message: 'unknown pane' };
        return { exitCode: 0, message: JSON.stringify({ sessionId: 'H1', answeredBy: { provider: 'sim-maker', model: 'sim-model' }, reply: 'CHILD_HARNESS_END done part' }) };
      }
      if (req.op === 'close') {
        panes.delete(req.pane);
        return { exitCode: 0, message: 'closed' };
      }
      return { exitCode: 0, message: JSON.stringify({ state: 'idle', pid: process.pid }) };
    },
    runResident: async (body) => {
      doSliceWork(body.cwd, body.workdir.body.artifactsDir);
      return {
        exitCode: 0,
        pid: process.pid,
        out: JSON.stringify({ sessionId: 'R1', answeredBy: { provider: 'sim-maker', model: 'sim-model' }, reply: 'CHILD_HARNESS_END done part' }),
      };
    },
  }));
}
`;

async function runMode(universeRoot: string, mode: 'mac' | 'spot') {
  const root = join(universeRoot, mode);
  const home = join(root, 'home');
  const command = join(root, 'bin/eln');
  const origin = join(root, 'origin.git');
  const captain = join(root, 'captain');
  const elsLogPath = join(root, 'els-calls.jsonl');
  for (const dir of [home, join(root, 'bin'), origin, join(root, 'config')]) mkdirSync(dir, { recursive: true });
  writeFileSync(elsLogPath, '');

  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...identity }, stdio: ['ignore', 'pipe', 'pipe'] });
  git(origin, ['init', '-q', '--bare', '-b', 'main']);
  git(root, ['clone', '-q', origin, captain]);
  writeFileSync(join(captain, 'part'), 'base\n');
  git(captain, ['add', '.']);
  git(captain, ['commit', '-qm', 'base']);
  git(captain, ['push', '-q', 'origin', 'HEAD:main']);
  git(root, ['clone', '-q', origin, join(home, 'fleet-repo')]);
  const base = git(captain, ['rev-parse', 'HEAD']).trim();

  const preload = join(root, 'world.ts');
  writeFileSync(preload, buildWorld(mode, elsLogPath));
  writeFileSync(join(root, 'command.ts'), `import { spawnElanous } from '${tree}/src/instance/spawn-elanous.ts';
const child = spawnElanous(['--config-dir', '${root}/config', '--test=${root}/state', ...process.argv.slice(2)], {
  stateDir: '${root}/state', stdio: 'inherit', env: { ...process.env, BUN_OPTIONS: '--preload ${preload}' },
});
process.on('SIGINT', () => child.kill('SIGINT'));
child.on('close', code => process.exit(code ?? 1));
`);
  writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${root}/command.ts" "$@"\n`);
  chmodSync(command, 0o755);

  const kept = Object.entries(process.env).filter(([key]) => !/^(?:ELANOUS_|FLEET_|GIT_|GH_|GITHUB_)/.test(key));
  let answer = '', said = '';
  const start = captainCodeStart(async () => { throw Error('Unexpected local body'); }, {
    code: () => true,
    source: () => ({ branch: 'OP/hand-slice', base }),
    localHost: 'captain',
    sleep: async () => {},
    git: args => { try { return git(captain, args).trim(); } catch { git(captain, ['fetch', '-q', 'origin']); return git(captain, args).trim(); } },
    room: () => ({ slots: { handhost: 1 }, skipped: [] }),
    remote: liveBatchRemote(origin, 120_000, {
      exec: argv => {
        const script = argv.at(-1)!.replace('bash -lc', 'bash -c');
        const child = spawn('bash', ['-c', script], {
          env: { ...Object.fromEntries(kept), ...identity, PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`, HOME: home } as unknown as NodeJS.ProcessEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        if (script.includes('fleet batch')) {
          child.stdout.on('data', d => { answer += d.toString(); });
          child.stderr.on('data', d => { said += d.toString(); });
        }
        return child;
      },
    }, { bodyKinds: await loadBatchBodyKinds(), implementBase: base, runId: `hand-${mode}` }),
  });

  const goal = 'Write done to part';
  const handle = await start({
    organ: 'hand-door', lease: `hand-${mode}`, role: 'make', template: 'dev-mission', lane: null, goal,
    brain: { model: 'sim-model' } as never,
    units: [{ id: 'make-1', goal, role: 'make', files: ['part'], verb: 'make', deliverable: 'code', base, body: 'hand', timeoutMin: 5 }],
  });
  assert.ok(!('refused' in handle), JSON.stringify(handle));
  const end = await handle.done;
  assert.equal(end.verdict, 'done', `${end.reason}\n${said.slice(-2000)}`);
  const envelope = JSON.parse(answer.slice(answer.indexOf('{'))).envelopes[0];
  assert.equal(envelope.measurement.driver, 'hand');
  const worked = envelope.answeredBy?.at(-1);
  assert.ok(worked?.model, 'answeredBy must name the model');
  assert.equal(end.brainMeasured, true);
  assert.equal(envelope.selectedBrain.model, 'sim-model');
  assert.equal(end.selectedBrain, worked.model);
  assert.equal(end.bodyKind, worked.provider);
  assert.ok(end.pid && end.pid > 0, 'pid must be reported');
  assert.equal(end.left, 0, 'no folders may remain');
  assert.equal(git(origin, ['show', `${handle.branch}:part`]), 'done\n');

  const elsCalls = readFileSync(elsLogPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { op: string; ws?: string; pane?: string });
  if (mode === 'mac') {
    const opened = elsCalls.filter(c => c.op === 'new');
    const closed = elsCalls.filter(c => c.op === 'close');
    assert.equal(opened.length, 1, 'Mac must open one fleet-only tab');
    assert.ok(opened[0]!.ws && opened[0]!.ws !== 'OP', `must use a fleet workspace, got ${opened[0]!.ws}`);
    assert.equal(closed.length, opened.length, 'remaining tabs must be 0');
  } else {
    assert.equal(elsCalls.length, 0, 'spot/fixed server must run screenless without els tabs');
  }
  return { end, elsCalls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNION-MEMBER-HAND-TAB',
  title: 'Hand tab returns a code slice on its own branch with receipt and brain, leaving 0 tabs and 0 folders',
  async run(ctx) {
    const contract = loadHeteroBodyContract();
    assert.equal(codeSliceBody(contract, 'hand'), 'hand', 'hand must be state: on in hetero-body.yaml');
    const [mac, spot] = await Promise.all([runMode(ctx.universeRoot, 'mac'), runMode(ctx.universeRoot, 'spot')]);
    ctx.recorder.event('union.hand-tab', { macTabs: mac.elsCalls.length, spotTabs: spot.elsCalls.length });
    return { ok: true };
  },
}];
