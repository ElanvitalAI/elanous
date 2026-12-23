import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import policy from '../../../graphs/policies/windows-screen-look.yaml';
import type { WindowsScreenResult } from './windows-screen.js';

/** Keep synchronous guest transport out of the daemon, with one deadline for the whole look. */
export async function measureWindowsScreenInChild(): Promise<WindowsScreenResult> {
  const unavailable: WindowsScreenResult = { measured: false, reason: 'Could not look at the Windows screen.' };
  try {
    const timeout = (policy as { timeout_ms?: unknown }).timeout_ms;
    if (!Number.isSafeInteger(timeout) || (timeout as number) < 1 || (timeout as number) > 120000) return unavailable;
    return await new Promise<WindowsScreenResult>(resolve => {
      const child = spawn(process.execPath, [fileURLToPath(new URL('./windows-screen-child.ts', import.meta.url))], {
        stdio: ['ignore', 'pipe', 'ignore'], env: process.env, detached: process.platform !== 'win32',
      });
      let output = '';
      let done = false;
      const finish = (result: WindowsScreenResult) => { if (!done) { done = true; clearTimeout(timer); resolve(result); } };
      const timer = setTimeout(() => {
        try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* already exited */ }
        finish({ measured: false, reason: 'The Windows screen look timed out.' });
      }, timeout as number);
      child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); if (output.length > 16384) child.kill('SIGKILL'); });
      child.on('error', () => finish(unavailable));
      child.on('close', code => {
        try {
          const value = JSON.parse(output);
          if (code === 0 && value?.measured === true && Number.isSafeInteger(value.width) && value.width > 0 && Number.isSafeInteger(value.height) && value.height > 0) return finish({ measured: true, width: value.width, height: value.height });
          if (code === 0 && value?.measured === false && typeof value.reason === 'string' && value.reason.trim()) return finish({ measured: false, reason: value.reason });
        } catch { /* malformed output is not a measurement */ }
        finish(unavailable);
      });
    });
  } catch { return unavailable; }
}
