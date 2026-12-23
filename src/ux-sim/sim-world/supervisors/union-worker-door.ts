// UNION-WORKER-DOOR: one member per kind of body goes through the worker's real `eln fleet batch` command. The captain, the remote launch
// script, the command, its goal checks, brain receipt, drivers, measurement, git and the envelope are real; the model, its ping and the host's
// size are synthetic. The host has no GitHub login, like a spot. A worker that names the wrong body or loses the brain it used turns this red.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { loadHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { loadBatchBodyKinds } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

const tree = join(import.meta.dir, '../../../..');
const identity = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };

/** The worker's edges: its size, the brain's answer to a ping, and the model or process that does the work. */
const world = `
import { spyOn } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as batch from '${tree}/src/worker/fleet-batch.ts';
import * as hq from '${tree}/src/worker/fleet-hq.ts';
import * as supply from '${tree}/src/kit/brain-supply/live.ts';
import * as child from '${tree}/src/worker/fleet-child-harness.ts';
import * as sub from '${tree}/src/worker/fleet-subagent-capsule.ts';
import * as mission from '${tree}/src/worker/fleet-mission.ts';
import * as handMod from '${tree}/src/worker/fleet-hand.ts';
import * as ta from '${tree}/src/worker/fleet-ta.ts';
import { gzipSync } from 'node:zlib';
import { createMissionOutStore } from '${tree}/src/agent-mission/mission-out.ts';
import { AgentRegistry } from '${tree}/src/agent/registry.ts';
import { testFakeLlmProvider } from '${tree}/src/ux-sim/fake-llm.ts';
spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: null, remote: () => false });
spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'sim', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 49152 });
const port = supply.liveBrainSupplyPort();
spyOn(supply, 'liveBrainSupplyPort').mockReturnValue({ ...port, resolve: name => ({ name, model: 'sim-model', provider: 'sim-maker', billing: 'subscription' }),
  seed: b => ({ ELANOUS_LLM_MODEL: b.model, ...(process.argv.includes('mission') ? { ELANOUS_LLM_PROVIDER: 'openai-codex' } : {}) }), ping: async () => ({ ok: true, toolCalls: 1 }) });
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const work = (cwd, artifacts) => {
  const branch = git(cwd, 'branch', '--show-current'), base = git(cwd, 'rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'part'), 'done\\n'); git(cwd, 'commit', '-qam', 'part'); git(cwd, 'push', '-q', 'origin', 'HEAD:refs/heads/' + branch);
  const head = git(cwd, 'rev-parse', 'HEAD');
  writeFileSync(join(artifacts, 'code-deliverable.json'), JSON.stringify({ kind: 'CODE', branch, base, head, files: ['part'],
    tests: { head, command: 'grep done part', exitCode: 0, receipt: '1' } }));
};
const options = { rulesGatePolicy: null, afterDone: null, salvagePushPolicy: null }, realChild = child.createChildHarnessFleetDriver;
spyOn(child, 'createChildHarnessFleetDriver').mockImplementation((host, given) => given?.runBody ? realChild(host, given) : realChild({ ...child.realChildHarnessHost,
  start(argv, cwd, env) {
    work(cwd, env.ELANOUS_ELAN_ARTIFACTS);
    return spawn('sh', ['-c', 'sleep 2; echo \\'{"sessionId":"S1","answeredBy":{"provider":"sim-maker","model":"sim-model"},"reply":"CHILD_HARNESS_END done part"}\\''], { cwd });
  } }, options));
// The universe answers every turn with its own fake model, so the member works when that model is first asked.
let member; const answer = testFakeLlmProvider.streamChat;
testFakeLlmProvider.streamChat = async function* (...args) { if (member) { const b = member; member = undefined; work(b.cwd, b.workdir.body.artifactsDir); } yield* answer.apply(this, args); };
spyOn(sub, 'liveSubagentCapsuleFleetDriver').mockImplementation(async () => sub.createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
  member = body; return { definition: { name: 'member', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, tools: [], provider: testFakeLlmProvider };
}, child.realChildHarnessHost, options, { read: () => undefined }));
// A mission ends its first turn before it has done anything; the same session is asked again and delivers.
const realMission = mission.createMissionFleetDriver, asked = [], ids = [1, 2].map(n => '00000000-0000-4000-8000-00000000000' + n);
spyOn(mission, 'createMissionFleetDriver').mockImplementation(() => realMission(child.realChildHarnessHost, options, async (body, args) => {
  if (args[1] === 'status') { await Bun.sleep(300); return { status: 'done', body: 'CHILD_HARNESS_END done part', answeredModel: 'sim-model' }; }
  asked.push(args.slice(0, 4).join(' '));
  if (asked.length === 2) { if (asked.join('|') !== 'mission run --agent codex|mission continue ' + ids[0] + ' --prompt-file') throw Error(asked.join('|')); work(body.cwd, body.workdir.body.artifactsDir); }
  const id = ids[asked.length - 1], store = createMissionOutStore(body.workdir.env.ELANOUS_STATE_DIR ?? body.workdir.stateRoot); store.create({ missionId: id, agent: 'codex', prompt: 'p', cwd: body.cwd, outputPath: body.cwd + '/o', targetOutputPath: body.cwd + '/o' });
  await store.setPids(id, { workerPid: process.pid });
  return { missionId: id };
}, 20));
const realHandSlice = handMod.createHandSliceFleetDriver;
spyOn(handMod, 'createHandSliceFleetDriver').mockImplementation(() => realHandSlice(child.realChildHarnessHost, options, {
  platform: 'linux',
  runResident: async body => {
    work(body.cwd, body.workdir.body.artifactsDir);
    return { exitCode: 0, pid: process.pid, out: JSON.stringify({ sessionId: 'H1', answeredBy: { provider: 'sim-maker', model: 'sim-model' }, reply: 'CHILD_HARNESS_END done part' }) };
  },
}));
const taJobs = new Map();
spyOn(ta.taPodBoundary, 'kubectl').mockImplementation((args, input) => {
  if (args[0] === 'apply' && input) {
    const doc = JSON.parse(input);
    if (doc.kind === 'Job') {
      const name = doc.metadata.name, launch = doc.metadata.labels?.['elanous.launch'] ?? name;
      const cmdArgs = doc.spec?.template?.spec?.containers?.[0]?.args ?? [];
      const metaMatch = /ELANOUS_TA_META=([A-Za-z0-9_-]+)/.exec(cmdArgs.join(' '));
      const meta = JSON.parse(Buffer.from(metaMatch[1], 'base64url').toString('utf8'));
      const originUrl = git(join(process.env.HOME, 'fleet-repo'), 'remote', 'get-url', 'origin');
      const dir = mkdtempSync(join(tmpdir(), 'door-ta-'));
      let head, branch = meta.branch, base = meta.base;
      try {
        execFileSync('git', ['clone', '-q', originUrl, dir], { encoding: 'utf8' });
        git(dir, 'checkout', '-q', '-B', branch, base);
        writeFileSync(join(dir, 'part'), 'done\\n');
        git(dir, 'config', 'user.name', 'sim'); git(dir, 'config', 'user.email', 'sim@example.invalid');
        git(dir, 'commit', '-qam', 'part');
        git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/' + branch);
        head = git(dir, 'rev-parse', 'HEAD');
      } finally { rmSync(dir, { recursive: true, force: true }); }
      const chunk = (p, c) => 'ELANOUS_POD_ARTIFACT ' + Buffer.from(p, 'utf8').toString('base64url') + ' 1/1 ' + gzipSync(Buffer.from(c, 'utf8')).toString('base64');
      const logs = [
        chunk('code-deliverable.json', JSON.stringify({ kind: 'CODE', branch, base, head, files: ['part'], tests: { head, command: 'grep done part', exitCode: 0, receipt: '1' } })),
        chunk('answered-by.json', JSON.stringify({ provider: 'sim-maker', model: 'sim-model' })),
        'ELANOUS_POD_RESULT_MARKER ' + launch + ' rc=0',
      ].join('\\n') + '\\n';
      taJobs.set(name, logs);
    }
    return { status: 0, stdout: 'created', stderr: '' };
  }
  if (args[0] === '-n' && args[2] === 'get' && args[3] === 'job') return taJobs.has(args[4]) ? { status: 0, stdout: 'Complete', stderr: '' } : { status: 1, stdout: '', stderr: 'not found' };
  if (args[0] === '-n' && args[2] === 'logs') { const l = taJobs.get(args[3].replace(/^job\\//, '')); return l ? { status: 0, stdout: l, stderr: '' } : { status: 1, stdout: '', stderr: 'not found' }; }
  if (args[0] === '-n' && args[2] === 'delete' && args[3] === 'job') { taJobs.delete(args[4]); return { status: 0, stdout: 'deleted', stderr: '' }; }
  return { status: 0, stdout: '', stderr: '' };
});
`;

export const simWorldScenarios: readonly SimWorldScenario[] = loadHeteroBodyContract().codeSlice.map(body => ({
  id: `GOAL-UNION-WORKER-DOOR-${body.toUpperCase()}`, title: `A ${body} member through the worker's real batch command`,
  async run(ctx) {
    const root = join(ctx.universeRoot, body), home = join(root, 'home'), command = join(root, 'bin/eln'), origin = join(root, 'origin.git'), captain = join(root, 'captain');
    for (const dir of [home, join(root, 'bin'), origin, join(root, 'config')]) mkdirSync(dir, { recursive: true });
    const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...identity }, stdio: ['ignore', 'pipe', 'pipe'] });
    git(origin, ['init', '-q', '--bare', '-b', 'main']); git(root, ['clone', '-q', origin, captain]);
    writeFileSync(join(captain, 'part'), 'base\n'); git(captain, ['add', '.']); git(captain, ['commit', '-qm', 'base']); git(captain, ['push', '-q', 'origin', 'HEAD:main']);
    git(root, ['clone', '-q', origin, join(home, 'fleet-repo')]);
    const base = git(captain, ['rev-parse', 'HEAD']).trim(), preload = join(root, 'world.ts');
    writeFileSync(preload, world);
    // The worker's own command, stamped with this scene's universe.
    writeFileSync(join(root, 'command.ts'), `import { spawnElanous } from '${tree}/src/instance/spawn-elanous.ts';
const child = spawnElanous(['--config-dir', '${root}/config', '--test=${root}/state', ...process.argv.slice(2)], { stateDir: '${root}/state', stdio: 'inherit',
  env: { ...process.env, BUN_OPTIONS: '--preload ${preload}' } });
process.on('SIGINT', () => child.kill('SIGINT')); child.on('close', code => process.exit(code ?? 1));
`);
    writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${root}/command.ts" "$@"\n`); chmodSync(command, 0o755);
    const kept = Object.entries(process.env).filter(([key]) => !/^(?:ELANOUS_|FLEET_|GIT_|GH_|GITHUB_)/.test(key));
    let answer = '', said = '';
    const start = captainCodeStart(async () => { throw Error('Unexpected local body'); }, {
      code: () => true, source: () => ({ branch: 'OP/door', base }), localHost: 'captain', sleep: async () => {}, git: args => { try { return git(captain, args); } catch { git(captain, ['fetch', '-q', 'origin']); return git(captain, args); } },
      room: () => ({ slots: { worker: 1 }, skipped: [] }),
      remote: liveBatchRemote(origin, 120_000, { exec: argv => {
        const child = spawn('bash', ['-c', argv.at(-1)!.replace('bash -lc', 'bash -c')], { stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...Object.fromEntries(kept), ...identity, HOME: home, PATH: `${root}/bin:${process.env.PATH}` } as unknown as NodeJS.ProcessEnv });
        child.stdout.on('data', chunk => { answer += chunk; }); child.stderr.on('data', chunk => { said += chunk; });
        return child;
      } }, { bodyKinds: await loadBatchBodyKinds(), implementBase: base, runId: 'door' }),
    });
    const goal = `Write done in the file part.\nUnion door: make. Work from ${base}. Never open or merge a PR.`;
    const handle = await start({ organ: 'door', lease: 'door-1', role: 'make', template: 'dev-mission', lane: null, goal, brain: { model: 'sim-model' } as never,
      units: [{ id: 'make-1', goal, role: 'make', files: ['part'], verb: 'make', deliverable: 'code', base, body, timeoutMin: 5, ...(body === 'ta' ? { isolationTags: ['size:large'] } : {}) }] });
    assert.ok(!('refused' in handle), JSON.stringify(handle));
    const end = await handle.done;
    ctx.recorder.event('union.worker-door', { body, end });
    assert.equal(end.verdict, 'done', `${end.reason}\n${said.slice(-2000)}`);
    const envelope = JSON.parse(answer.slice(answer.indexOf('{'))).envelopes[0];
    assert.equal(envelope.measurement.driver, body);
    // The receipt names the brain that answered.
    const worked = envelope.answeredBy?.at(-1);
    assert.ok(worked?.model); assert.equal(end.brainMeasured, true);
    assert.equal(envelope.selectedBrain.model, 'sim-model'); assert.equal(end.selectedBrain, worked.model); assert.equal(end.bodyKind, worked.provider);
    assert.ok(end.gbHours! > 0 && end.minutes! > 0, JSON.stringify(envelope.measurement));
    assert.equal(end.left, 0); assert.equal(git(origin, ['show', `${handle.branch}:part`]), 'done\n');
    return { ok: true };
  },
}));
