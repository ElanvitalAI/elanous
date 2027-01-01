// 1 January: three bodies had written their result and kept their seats for hours. Each program waited for a `bash` that its body had opened while its turn
// was ending. Real: the body's tools and their end, the end of the batch command, the two reads that HQ sends to a server. Synthetic: the batch's folder.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchPtyShellTool } from '../../../boot/daemon-tools/pty-shell.js';
import { readBatchOutcome, readBatchScript } from '../../../kit/fleet-conductor/batch-read.js';
import { endedScript } from '../../../kit/fleet-conductor/body-ended.js';
import { capsuleTools, endBodyShells } from '../../../worker/capsule-tools.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RESULT = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G', state: 'done', summary: 'finished' }] }, null, 2) + '\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-FINISHED-BATCH-GIVES-ITS-SEAT-BACK',
  title: 'A batch that has written its result ends, and HQ takes the result also while the program still lives',
  async run(ctx) {
    const root = ctx.universeRoot, cwd = join(root, 'checkout'); mkdirSync(cwd, { recursive: true });
    const open = async () => ((await dispatchPtyShellTool('PtyShellList', {}) as { output: string }).output.match(/pty_\w+/gu) ?? []).length;
    // 1. The turn ends while its body opens a shell.
    const before = await open(), tools = capsuleTools('L2b', cwd, { specs: [], dispatch: async () => null });
    const late = tools.dispatch('PtyShellStart', { cmd: 'sh' });
    await endBodyShells(cwd);
    const told = JSON.stringify(await late).includes('has ended'), left = await open() - before;

    // 2. The command has its result out and something is still open. Another command is left alone.
    const program = join(root, 'held.ts');
    writeFileSync(program, `import { endAfterResult } from ${JSON.stringify(join(import.meta.dir, '../../../cli/cli-shutdown.ts'))};
setInterval(() => {}, 1000); process.exitCode = 1; console.log('the result'); endAfterResult(process.argv.slice(2), 300);\n`);
    const held = (...args: string[]) => spawnSync(process.execPath, [program, ...args], { encoding: 'utf8', timeout: 8_000 });
    const batch = held('fleet', 'batch', '--json'), other = held('fleet', 'status');

    // 3. HQ reads a batch whose program lives: an old whole result counts, a fresh one or a part of one does not.
    const work = join(root, 'work/b1'); mkdirSync(work, { recursive: true });
    const living = spawn('sleep', ['120']), out = join(work, 'batch.out');
    try {
      writeFileSync(join(work, 'batch.pid'), String(living.pid));
      const ask = (script: string) => spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: root } });
      const look = (text: string, minutes: number) => {
        writeFileSync(out, text); const at = Date.now() / 1000 - minutes * 60; utimesSync(out, at, at);
        return { read: readBatchOutcome(ask(readBatchScript('~/work/b1', 'b1'))), ended: ask(endedScript([{ id: 'b1', host: 'h', state: 'placed' }], id => `"$HOME"/work/${id}`)).stdout.trim().split(' ')[0] };
      };
      const old = look(RESULT, 20), fresh = look(RESULT, 1), part = look(RESULT.slice(0, 60), 20), empty = look('', 20);
      const seen = { told, left, batch: [batch.status, batch.stdout.trim()], other: other.signal, old: [old.read === RESULT, old.ended], running: [fresh, part, empty].map(r => [r.read, r.ended]) };
      ctx.recorder.event('fleet.finished-batch', seen);
      return JSON.stringify(seen) === JSON.stringify({ told: true, left: 0, batch: [1, 'the result'], other: 'SIGTERM', old: [true, 'b1'], running: [[null, ''], [null, ''], [null, '']] })
        ? { ok: true } : simWorldFailure(JSON.stringify(seen), 'seat-not-given-back');
    } finally { living.kill(); await endBodyShells(cwd); }
  },
}];
