// Test seam: an in-memory Parallels guest that answers the prlctl calls the transport makes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { runScenario, scenarioConfig, scenarioPython } from '../../../land-graph/win-scenario-runner.js';
import { prlctlTransport, vmProbe, withSnapshot, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

/** `transient(call#, body)` = answer that exec with prlctl's «PrlJob_GetResult: Invalid argument» (PRL-TRANSPORT-DEPLOY-RETRY) ·
 *  `shareDir` = the carrier share folder as the guest sees it (Copy-Item reads from it) · `homeShare` = the home share is visible. */
export function fakePrl(o: { fail?: 'script' | 'timeout' | 'switch' | 'resume'; steps?: string[]; resumeTo?: string; snapshotState?: 'stopped' | 'suspended'; memoryMb?: number; cpus?: number;
  transient?: (n: number, body: string) => boolean; shareDir?: string; homeShare?: boolean } = {}) {
  const files = new Map<string, Buffer>();
  const calls: string[][] = [];
  let state = 'suspended';
  let execs = 0;
  const name = (body: string, re: RegExp) => body.match(re)?.[1] ?? '';
  const run: PrlRun = (args) => {
    calls.push(args);
    const [verb] = args;
    if (verb === 'status') return { status: 0, stdout: `VM x exist ${state}\n` };
    if (verb === 'list' && args.includes('-a') && args.includes('-j')) return { status: 0, stdout: JSON.stringify([{ status: state }]) };
    if (verb === 'list' && args.includes('-i') && args.includes('-j')) return { status: 0, stdout: JSON.stringify([{ Hardware: { memory: { size: `${o.memoryMb ?? 16384}Mb` }, cpu: { cpus: o.cpus ?? 6 } } }]) };
    if (verb === 'snapshot-switch') { if (o.fail === 'switch') return { status: 1, stdout: '' }; state = o.snapshotState ?? 'suspended'; return { status: 0, stdout: '' }; }
    if (verb === 'set') return { status: state === 'stopped' ? 0 : 1, stdout: '' };
    if (verb === 'resume' || verb === 'start') { if (o.fail === 'resume') return { status: 1, stdout: '' }; state = o.resumeTo ?? 'running'; return { status: 0, stdout: '' }; }
    if (verb === 'suspend') { state = 'suspended'; return { status: 0, stdout: '' }; }
    if (verb !== 'exec' || args[2] !== '--current-user') return { status: 2, stdout: '' };
    if (state !== 'running') return { status: 1, stdout: '' };
    const body = args.at(-1)!;
    execs++;
    if (o.transient?.(execs, body)) return { status: 1, stdout: '', stderr: 'Failed to execute: PrlJob_GetResult: Invalid argument' };
    if (body.includes('Set-Content') && /\.b64\.\d+'/.test(body)) {
      files.set(name(body, /'([\w.-]+\.b64\.\d+)'/), Buffer.from(name(body, /-Value '([^']*)'/)));
    } else if (body.includes('WriteAllBytes') && body.includes('[byte[]]@()')) {
      const n = name(body, /'([\w.-]+)'\), \[byte\[\]\]@\(\)\)/);
      if (!n) return { status: 1, stdout: '' };
      files.set(n, Buffer.alloc(0));
    } else if (body.includes('WriteAllBytes')) {
      const n = name(body, /'([\w.-]+)'\), \[Convert\]/);
      const count = Number(name(body, /0\.\.(\d+)/)) + 1;
      const parts = Array.from({ length: count }, (_, i) => files.get(n + '.b64.' + i));
      if (parts.some(x => !x)) return { status: 1, stdout: '' };
      files.set(n, Buffer.from(parts.map(x => x!.toString()).join(''), 'base64'));
    } else if (body.includes('Copy-Item -Force -LiteralPath')) {
      const n = name(body, /\\([\w.-]+)' -Destination/);
      if (!o.shareDir) return { status: 1, stdout: '' };
      try { files.set(n, readFileSync(join(o.shareDir, n))); } catch { return { status: 1, stdout: '' }; }
    } else if (body.includes('Test-Path -LiteralPath')) {
      return { status: 0, stdout: o.homeShare ? 'yes\r\n' : 'no\r\n' };
    } else if (body.includes('ToBase64String')) {
      const f = files.get(name(body, /'([\w.-]+)'\)\)\)$/));
      return f ? { status: 0, stdout: f.toString('base64') + '\r\n' } : { status: 1, stdout: '' };
    } else if (body.includes("'probe.ps1'")) {
      if (o.fail === 'timeout') return { status: null, stdout: '', timedOut: true };
      if (o.fail === 'script') return { status: 1, stdout: '' };
      files.set('probe.json', Buffer.from(JSON.stringify({ ps: '5.1.26100', build: 26300, arch: 'ARM64', win11: true, winget: 'v1.30', culture: 'ko-KR', frame: true })));
      files.set('probe.png', Buffer.from('png'));
    } else if (body.includes('Stop-Process')) {
      // The runner of a call that timed out is ended in the guest.
      return { status: 0, stdout: '' };
    } else if (body.includes('uia_runner.py')) {
      for (const line of o.steps ?? []) files.set(JSON.parse(line).id + '.step.json', Buffer.from(line));
      for (const line of o.steps ?? []) if (JSON.parse(line).sha256) files.set(JSON.parse(line).id + '.png', Buffer.from('frame'));
      if (o.fail === 'timeout') return { status: null, stdout: '', timedOut: true };
    }
    return { status: 0, stdout: '' };
  };
  return { run, files, calls, state: () => state, execs: () => execs };
}

export const fakeCarrierWith = (memory: (cmd: string) => { status: number | null; stdout: string }) => (cmd: string) => {
  if (cmd.startsWith('# ELANOUS_ADAPTIVE_ACQUIRE')) return { status: 0, stdout: 'acquired' };
  if (cmd.startsWith('# ELANOUS_ADAPTIVE_RELEASE')) return { status: 0, stdout: 'released' };
  if (cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_START')) return { status: 0, stdout: 'ready' };
  if (cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_ACTIVATE') || cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_STOP')) return { status: 0, stdout: 'ok' };
  return memory(cmd);
};
export const fakeCarrier = fakeCarrierWith(() => ({ status: 0, stdout: 'System-wide memory free percentage: 85%\n' }));
const head = 'a'.repeat(40);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const pass = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'].map(id =>
  JSON.stringify({ id, result: 'pass', sha256: sha('frame'), ms: 31, ...(id === 'doctor' ? { rc: 0 } : {}),
    ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 29 } } : {}) }));

export async function prlScenario(root: string, pr: number, fake: ReturnType<typeof fakePrl>) {
  const store = winStore(root, () => 'b'.repeat(40));
  const vm = { host: 'local', vm: 'sim-vm', snapshot: '{sim-snap}' };
  const out = await withSnapshot(vm, fake.run, () => runScenario({ root, store, pr, head, scenario: 'first-run-no-wsl',
    hosts: [], target: 'prl:sim-vm@local',
    transport: (_h, dir) => prlctlTransport({ run: fake.run, vm: vm.vm, dir, timeoutMs: 1000, python: scenarioPython(),
      config: steps => scenarioConfig(steps, head) }) }), undefined, undefined, fakeCarrier);
  return { out, store };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-SCENARIO-PRLCTL-TRANSPORT',
  title: 'Parallels VM transport: snapshot → run → evidence → restore, whatever the run did',
  async run(ctx) {
    for (const [pr, fake, result] of [
      [201, fakePrl({ steps: pass }), 'pass'],
      [202, fakePrl({ steps: pass.slice(0, 2), fail: 'timeout' }), 'fail'],
      [203, fakePrl({ steps: [...pass.slice(0, 2), JSON.stringify({ id: 'no-wsl', result: 'fail', sha256: sha('frame'), ms: 9 })] }), 'fail'],
    ] as const) {
      const { out, store } = await prlScenario(ctx.universeRoot, pr, fake);
      assert('value' in out, JSON.stringify(out));
      assert.equal(out.value?.result, result);
      assert.equal(out.restore.ok, true);
      assert.equal(fake.state(), 'suspended');
      assert.deepEqual(store.show(pr).map(r => r.result), [result]);
      assert(fake.calls.every(c => c[0] !== 'exec' || c[2] === '--current-user'));
      ctx.recorder.event('desktop.prl-scenario', { pr, result, restore: out.restore.state });
    }
    const probe = fakePrl();
    const dir = join(ctx.universeRoot, 'probe');
    mkdirSync(dir, { recursive: true });
    const r = await vmProbe({ host: 'local', vm: 'sim-vm', snapshot: '{sim-snap}' }, dir, probe.run, undefined, { carrier: fakeCarrier });
    assert.equal(r.result, 'pass');
    const switched = fakePrl({ fail: 'switch' });
    const refused = await vmProbe({ host: 'local', vm: 'sim-vm', snapshot: '{sim-snap}' }, dir, switched.run, undefined, { carrier: fakeCarrier });
    assert.equal(refused.result, 'fail');
    assert(!switched.calls.some(c => c[0] === 'exec'));
    ctx.recorder.event('desktop.prl-probe', { result: r.result, refused: refused.result });
    return { ok: true };
  },
}];
