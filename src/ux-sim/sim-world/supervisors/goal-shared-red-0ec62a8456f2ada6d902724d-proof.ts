// Exercise the actual page import graph and its synthetic regression cases.
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-0EC62A8456F2ADA6D902724D-PROOF',
  title: 'Page imports stay isolated from the server',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const child = Bun.spawn([process.execPath, 'test', 'scripts/ratchets/page-imports-stay-small.test.ts'], {
      cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) return simWorldFailure(`${stdout}\n${stderr}`, 'page-import-ratchet');
    // A successful empty test run is not evidence of either contract.
    if (!stderr.includes('(pass) no import of the page brings a large part of the server with it') ||
        !stderr.includes('(pass) a type taken from a large file is seen, however it is written')) {
      return simWorldFailure(`${stdout}\n${stderr}`, 'missing-page-import-check');
    }
    ctx.recorder.event('page-imports.checked', { exit: code });
    return { ok: true };
  },
}];
