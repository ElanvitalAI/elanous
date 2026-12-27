import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { terminateTree } from '../shell-primitive/terminate-tree.js';

const worker = fileURLToPath(new URL('./host-sanity-retire-worker.ts', import.meta.url));
const RESULT = 'SANITY_RETIRE_RESULT ';

/** Run one retirement in its own process group, so a stuck external operation cannot hold this job forever.
 * The parent retains the per-host fence until the child and its termination attempt have finished. */
export async function retireInProcess(host: string, provider: string, instance: string, timeoutMs: number, script = worker): Promise<void> {
  const child = spawn(process.execPath, [script, host, provider, instance], {
    detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '', expired = false;
  let stopping: ReturnType<typeof terminateTree> | undefined;
  child.stdout.on('data', chunk => { stdout = (stdout + String(chunk)).slice(-65536); });
  child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-65536); });
  const timer = setTimeout(() => {
    expired = true;
    stopping = terminateTree(child, { group: process.platform !== 'win32', descendants: process.platform === 'win32', firstSignal: 'SIGKILL' });
  }, Math.max(1, timeoutMs));
  try {
    const status = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (stopping) await stopping;
    if (expired) throw Error('retire(over budget)');
    const row = stdout.split('\n').reverse().find(line => line.startsWith(RESULT));
    let result: { ok?: boolean; why?: string } | undefined;
    try { if (row) result = JSON.parse(row.slice(RESULT.length)); } catch { /* malformed output is not success */ }
    if (status !== 0 || result?.ok !== true) {
      const why = result?.why ?? stderr.trim() ?? 'No retirement confirmation';
      throw Error(why.replace(/^Error: /, '') || 'No retirement confirmation');
    }
  } finally { clearTimeout(timer); }
}
