import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { advance, checkResults, clearHosts, readPiece, type Piece } from '../../../land-graph/train/clear-sweep.js';
import { decodeRemoteRun } from '../../../self-implement/gate-remote.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLEAR-SUITE-LARGE-HOST',
  title: 'Clear suite shards wait for large hosts',
  async run(ctx) {
    const facts = [
      { host: 'small-mac', tags: ['os:macos', 'billing:owned'], guardian: { capacity: { memGb: 32 } } },
      { host: 'large-mac', tags: ['os:macos', 'billing:owned'], guardian: { capacity: { memGb: 64 } } },
      { host: 'large-server', paid: true, tags: ['os:linux', 'billing:fixed'], guardian: { capacity: { memGb: 256 } } },
      { host: 'spot', preemptible: true, tags: ['os:linux', 'billing:spot'], spotProfile: { tailnetIp: null, ramGiB: 64 } },
      { host: 'unknown', guardian: {} },
    ] as unknown as HostFact[];
    const pieces = (): Piece[] => Array.from({ length: 3 }, (_, index) => ({ check: 'suite', index, of: 3, state: 'queued', tries: 0 }));
    const makeRun = () => ({ at: '2026-12-23T00:00:00.000Z', main: 'abc', batch: { outcome: 'ok' }, pieces: pieces() });
    const launched: string[] = [];
    let available = ['small-mac', 'large-mac', 'large-server', 'spot', 'unknown'];
    const ports = {
      hosts: (p: Piece, main: string) => clearHosts(p, main, { placement: () => available, facts: () => facts }),
      launch: (p: Piece) => { launched.push(p.host!); return { state: 'running' as const }; },
      poll: () => ({ kind: 'pending' as const, why: 'running' }),
      collected: () => {},
    };
    const now = new Date('2026-12-23T00:00:00.000Z');
    const run = makeRun();
    advance(run, ctx.universeRoot, ports, now);
    ctx.recorder.event('placements', { launched });
    if (launched.length !== 3 || launched.filter(h => h === 'small-mac' || h === 'large-mac').length !== 0 || launched.some(h => !['large-server', 'spot'].includes(h)))
      return { ok: false, diff: `Expected 3 large-host placements and 0 Macs; got ${JSON.stringify(launched)}` };
    available = ['small-mac', 'large-mac', 'unknown'];
    const waiting = makeRun();
    advance(waiting, ctx.universeRoot, ports, now);
    if (waiting.pieces.some(p => p.state !== 'queued') || launched.length !== 3)
      return { ok: false, diff: 'Expected all shards to wait when no large host is available' };
    // A real Bun test stalls after its file heading. Kill the real suite stream, then feed its retained output
    // through the same remote decoder and collector used for a supervisor timeout and a memory-box kill.
    const dir = join(ctx.universeRoot, 'test');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'stalled.test.ts'), "import { test } from 'bun:test'; test('stalls', async () => { await new Promise(() => {}); });\n");
    const modulePath = resolve(import.meta.dir, '../../../land-graph/train/clear-sweep.ts');
    symlinkSync(resolve(import.meta.dir, '../../../../scripts'), join(ctx.universeRoot, 'scripts'));
    symlinkSync(resolve(import.meta.dir, '../../../../node_modules'), join(ctx.universeRoot, 'node_modules'));
    const command = `import {runPiece} from ${JSON.stringify(modulePath)}; await runPiece('suite', 0, 1);`;
    for (const args of [['init', '-q'], ['add', 'test/stalled.test.ts']]) {
      const git = spawnSync('git', args, { cwd: ctx.universeRoot });
      if (git.status !== 0) return { ok: false, diff: `Cannot set up test checkout: git ${args[0]} failed` };
    }
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn('bun', ['-e', command], { cwd: ctx.universeRoot, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let text = '';
      const timer = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch {} reject(Error('test file heading was not observed')); }, 15000);
      child.stderr.on('data', (chunk: Buffer) => {
        text += chunk.toString();
        if (text.includes('test/stalled.test.ts:\n')) { try { process.kill(-child.pid!, 'SIGKILL'); } catch {} }
      });
      child.on('error', reject);
      child.on('close', () => { clearTimeout(timer); resolveOutput(text); });
    });
    const timeoutOutcome = decodeRemoteRun({ rc: 97, stdout: '', stderr: output + '\n__GATE_REMOTE_INFRA=run-timeout\n' }, 'abc', 'large-server', 1);
    const memoryOutcome = decodeRemoteRun({ rc: 125, stdout: '', stderr: output + '\nCHECK_BOX_MEMORY limit exceeded\n' }, 'abc', 'large-server', 1);
    const timeout = readPiece(timeoutOutcome);
    const memory = readPiece(memoryOutcome);
    ctx.recorder.event('interrupted-files', { timeout, memory });
    if (timeout.state !== 'unknown' || !timeout.why?.includes('test file: test/stalled.test.ts'))
      return { ok: false, diff: `Timeout must identify test/stalled.test.ts: ${JSON.stringify(timeout)}` };
    if (memory.state !== 'unknown' || !memory.why?.includes('test file: test/stalled.test.ts'))
      return { ok: false, diff: `Memory interruption must identify test/stalled.test.ts: ${JSON.stringify(memory)}` };
    for (const outcome of [timeoutOutcome, memoryOutcome]) {
      const cut = makeRun();
      cut.pieces = [{ check: 'suite', index: 0, of: 1, state: 'running', tries: 3, id: 'abc', host: 'large-server', startedAt: now.toISOString() }];
      advance(cut, ctx.universeRoot, { ...ports, poll: () => outcome }, now);
      const result = checkResults(cut, undefined).suite!;
      if (result.outcome !== 'unknown' || !result.unknown?.[0]?.includes('test file: test/stalled.test.ts'))
        return { ok: false, diff: `Collected interruption must retain its file: ${JSON.stringify(result)}` };
    }
    return { ok: true };
  },
}];
