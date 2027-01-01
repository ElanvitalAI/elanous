// Partial evidence: exercise the unchanged M1 test and existing real CLI Play checks.
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { spyOn } from 'bun:test';
import * as skillRunner from '../../../skills/runner.js';
import * as mcpCaller from '../../../cli/mcp-call.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES, type PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import { loadWeavePlayPolicy } from '../../../graph-v2/play/policy.js';
import { simWorldScenarios as cliScenes } from './weave-play-cli.js';
import { simWorldScenarios as dspScenes } from './build-sim-device.js';
import type { SimWorldScenario } from '../types.js';
import { createFakeWorld } from '../../simkit/fake-world.js';
import { createFakeHarness } from '../../../playground-scenario/fake-harness.js';
import { fakePlayDoor } from '../../../../apps/pwa/src/components/editor/weave-play-fake.js';

// Snapshot every entry, not just weave-play: existing files, nested directories and links count.
function stateSnapshot(root: string): string {
  const rows: string[] = [];
  const visit = (relative: string) => {
    const path = join(root, relative);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) rows.push(`link ${relative} ${readlinkSync(path)}`);
    else if (stat.isDirectory()) {
      rows.push(`dir ${relative} ${stat.mode}`);
      for (const name of readdirSync(path).sort()) visit(join(relative, name));
    } else if (stat.isFile()) rows.push(`file ${relative} ${stat.mode} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`);
    else throw new Error(`unsupported state entry: ${relative}`);
  };
  visit('.');
  return JSON.stringify(rows);
}

async function refusalState(root: string) {
  const yaml = readFileSync(resolve(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml'), 'utf8');
  const policy = loadWeavePlayPolicy();
  mkdirSync(join(root, 'existing'), { recursive: true });
  writeFileSync(join(root, 'existing', 'sentinel'), 'must stay unchanged');
  const originalFetch = globalThis.fetch;
  const effects = { fetch: 0, mcp: 0, skill: 0 };
  const rejectFetch = () => { effects.fetch++; throw new Error('unexpected external fetch'); };
  globalThis.fetch = Object.assign(async () => rejectFetch(), { preconnect: rejectFetch });
  const mcp = spyOn(mcpCaller, 'callDaemonMcpTool').mockImplementation(async () => { effects.mcp++; throw new Error('unexpected external MCP'); });
  const skill = spyOn(skillRunner, 'runSkillEnvelope').mockImplementation(async () => { effects.skill++; throw new Error('unexpected external skill'); });
  try {
    const cases = [
      { request: { universe: 'test' }, reason: 'universe-refused:' },
      { request: { from: 'no-such-node' }, reason: 'unknown-node:' },
      { request: { edges: { count: policy.edges.maxCount + 1, seed: 1 } }, reason: 'edge-count-over-cap:' },
    ];
    const observations = [];
    for (const { request, reason } of cases) {
      const before = stateSnapshot(root);
      const response = await handleWeavePlay('POST', WEAVE_PLAY_ROUTES.play('weave-play-demo'),
        new Request('data:,', { method: 'POST', body: JSON.stringify({ yaml, ...request }) }), { root, policy });
      const result = await response.json() as PlayResponse;
      const after = stateSnapshot(root);
      observations.push({ reason, status: response.status, result, unchanged: before === after, effects: { ...effects } });
      if (response.status !== 400 || result.ok || !result.error.startsWith(reason) || /[\r\n]/.test(result.error)
        || before !== after || effects.fetch !== 0 || effects.mcp !== 0 || effects.skill !== 0)
        return { ok: false as const, observations };
    }
    return { ok: true as const, observations };
  } finally {
    globalThis.fetch = originalFetch;
    mcp.mockRestore();
    skill.mockRestore();
  }
}

// Trace the request itself, including all threads and child processes, independently of JS mocks.
// A read-only host mount and a separate network namespace prevent escaped side effects.
function traceRefusals(root: string) {
  if (process.platform !== 'linux') return { ok: false, reason: 'Linux syscall tracing unavailable' };
  mkdirSync(root, { recursive: true });
  const trace = join(root, 'syscalls.trace');
  const worker = resolve(import.meta.dir, 'weave-play-refusal-trace-worker.ts');
  const command = spawnSync('bwrap', [
    '--ro-bind', '/', '/', '--bind', root, root, '--unshare-net', '--',
    'strace', '-f', '-qq', '-yy', '-s', '512',
    '-e', 'trace=%file,%process,%network,write,writev,pwrite64,pwritev,pwritev2,sendfile,splice,copy_file_range,ftruncate,fallocate,io_uring_setup,io_uring_enter,io_uring_register,mmap',
    '-o', trace, process.execPath, worker, root,
  ], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, HOME: root, TMPDIR: root, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' } });
  if (command.status !== 0) return { ok: false, reason: 'syscall tracing failed', status: command.status, error: command.error?.message, stderr: command.stderr?.slice(-1000) };
  let lines: string[];
  try { lines = readFileSync(trace, 'utf8').split('\n'); } finally { unlinkSync(trace); }
  const forbidden = /^(?:creat|unlink|unlinkat|rename|renameat|renameat2|mkdir|mkdirat|rmdir|link|linkat|symlink|symlinkat|chmod|fchmod|fchmodat|chown|fchown|fchownat|lchown|truncate|ftruncate|utime|utimes|utimensat|mknod|mknodat|fallocate|write|writev|pwrite64|pwritev|pwritev2|sendfile|splice|copy_file_range|io_uring_setup|io_uring_enter|io_uring_register|socket|socketpair|connect|bind|listen|accept|accept4|sendto|sendmsg|sendmmsg|recvfrom|recvmsg|recvmmsg|shutdown|execve|execveat|fork|vfork)$/;
  const windows: string[][] = [[], [], []];
  const starts = [0, 0, 0];
  const ends = [0, 0, 0];
  let active = -1;
  for (const line of lines) {
    const start = line.match(/\bwrite\(1<[^>]*>, "REFUSAL_START_([0-2])/);
    const end = line.match(/\bwrite\(1<[^>]*>, "REFUSAL_END_([0-2])/);
    if (start) { const index = Number(start[1]); if (active !== -1) return { ok: false, reason: 'overlapping trace markers' }; active = index; starts[index]++; continue; }
    if (end) { const index = Number(end[1]); if (active !== index) return { ok: false, reason: 'unmatched trace marker' }; ends[index]++; active = -1; continue; }
    if (active < 0) continue;
    const syscall = line.match(/^\d+\s+(\w+)\(/)?.[1];
    if (!syscall) continue;
    const writesOpen = /^(open|openat|openat2)$/.test(syscall) && /O_(WRONLY|RDWR|CREAT|TRUNC|TMPFILE)/.test(line);
    const newProcess = /^(clone|clone3)$/.test(syscall) && !line.includes('CLONE_THREAD');
    const sharedMapping = syscall === 'mmap' && line.includes('PROT_WRITE') && line.includes('MAP_SHARED');
    if (writesOpen || newProcess || sharedMapping || forbidden.test(syscall)) windows[active]!.push(line.slice(0, 1000));
  }
  const reasons = ['universe-refused:', 'unknown-node:', 'edge-count-over-cap:'];
  let responses: Array<{ status: number; body: { ok: boolean; error?: string } }>;
  try { responses = JSON.parse(command.stdout.trim().split('\n').at(-1) ?? ''); }
  catch { return { ok: false, reason: 'worker response missing', output: command.stdout.slice(-1000) }; }
  const checks = reasons.map((reason, index) => ({
    reason, starts: starts[index], ends: ends[index], effects: windows[index],
    response: responses[index],
    ok: starts[index] === 1 && ends[index] === 1 && windows[index]!.length === 0
      && responses[index]?.status === 400 && responses[index]?.body.ok === false
      && responses[index]?.body.error?.startsWith(reason) === true && !/[\r\n]/.test(responses[index]?.body.error ?? ''),
  }));
  return { ok: active === -1 && checks.every((check) => check.ok), checks };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-FAKE-WORLD-ONE',
  title: 'Unchanged M1 and real Play CLI refusal checks',
  async run(ctx) {
    const fake = createFakeWorld({ stubs: { node: { result: 'node-value' }, 'cap@1': { result: 'contract-value' } }, failFirst: { node: 1 } });
    if (fake.stubFor('node', 'cap@1')?.result !== 'node-value' || !fake.failFirst('node', 'cap@1') || fake.failFirst('node', 'cap@1'))
      return { ok: false, reason: 'shared fake-world precedence or fail-first differs', diff: 'Expected node-value then true, false.' };
    const harness = createFakeHarness();
    harness.harness.setTheme('night');
    harness.harness.dismiss();
    if (JSON.stringify(harness.state.events) !== '[{"type":"theme","name":"night"},{"type":"dismiss","id":null}]')
      return { ok: false, reason: 'fake harness journal differs', diff: JSON.stringify(harness.state.events) };
    const door = fakePlayDoor(1);
    const canvasResult = await door.client.playWeave('weave-play-demo', { universe: 'sim', set: '기본' });
    if (!canvasResult.ok || canvasResult.play.status !== 'done' || JSON.stringify(door.requests) !== '[{"universe":"sim","set":"기본"}]')
      return { ok: false, reason: 'fake canvas play differs', diff: JSON.stringify({ canvasResult, requests: door.requests }) };
    const refusals = await refusalState(join(ctx.universeRoot, 'refusal-state'));
    ctx.recorder.event('refusal.state-and-effects', refusals);
    if (!refusals.ok) return { ok: false, reason: 'refusal changed state or reached an outside boundary', diff: JSON.stringify(refusals) };
    const trace = traceRefusals(join(ctx.universeRoot, 'refusal-syscall-trace'));
    ctx.recorder.event('refusal.syscalls', trace);
    if (!trace.ok) return { ok: false, reason: 'refusal syscall observation failed', diff: JSON.stringify(trace) };
    const m1 = spawnSync('bun', ['test', 'src/graph-v2/author/m1-e2e.sim.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'),
      env: { ...process.env, TMPDIR: ctx.universeRoot, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      encoding: 'utf8', timeout: 120_000,
    });
    const output = `${m1.stdout ?? ''}\n${m1.stderr ?? ''}`;
    ctx.recorder.event('m1.test', { status: m1.status, signal: m1.signal, output: output.slice(-2000) });
    if (m1.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output))
      return { ok: false, reason: 'unchanged M1 test failed or was not measured', diff: output.slice(-2000) };
    const dsp = await dspScenes[0]!.run(ctx);
    if (!dsp.ok) return dsp;
    const cli = await cliScenes[0]!.run(ctx);
    if (!cli.ok) return cli;
    return { ok: true, summary: 'Unchanged M1 test, DSP Play, and existing real CLI refusal scene passed; shared fake-world unification is not measured.' };
  },
}];
