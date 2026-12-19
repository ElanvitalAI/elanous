import '../platform/windows-child-hide-install.js';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';

/** Only a confirmed terminal observation allows reconciliation to release an uncertain launch. */
export function writeHarnessQueueReceipt(receiptPath: string, state: 'started' | 'finished' | 'not-started', exitCode?: number): void {
  const temp = `${receiptPath}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify({ state, at: new Date().toISOString(), ...(exitCode === undefined ? {} : { exitCode }) }), { flag: 'wx', mode: 0o600 });
  renameSync(temp, receiptPath);
}

export async function runHarnessQueueChild(
  receiptPath: string, command: string, args: string[],
  start: typeof spawn = spawn,
): Promise<number> {
  const record = (state: 'started' | 'finished' | 'not-started') => writeHarnessQueueReceipt(receiptPath, state);
  let child: ReturnType<typeof spawn>;
  try { child = start(process.execPath, [command, ...args], { stdio: 'inherit', env: process.env }); }
  catch { record('not-started'); return 1; }
  return await new Promise<number>((done) => {
    let started = false;
    child.once('spawn', () => {
      started = true;
      record('started');
      child.once('exit', (code) => { writeHarnessQueueReceipt(receiptPath, 'finished', code ?? 1); done(code ?? 1); });
    });
    child.once('error', () => {
      if (!started) { record('not-started'); done(1); }
    });
  });
}

if (import.meta.main) {
  const [receiptPath, command, ...args] = process.argv.slice(2);
  if (!receiptPath || !command) throw new Error('queue child requires receipt path and command');
  void runHarnessQueueChild(receiptPath, command, args).then((code) => { process.exitCode = code; });
}
