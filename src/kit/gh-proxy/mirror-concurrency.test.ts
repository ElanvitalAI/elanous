import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mirrorStatePath } from './mirror.js';

test('20 independent processes refresh one mirror only once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mirror-concurrent-'));
  try {
    const stateRoot = join(root, 'state');
    mkdirSync(join(stateRoot, 'gh-proxy'), { recursive: true });
    const state = { schema: 1, mirror: join(root, 'mirror.git'), upstream: 'https://github.invalid/a/b', consumers: [], lastOkAt: null, lastTryAt: null, lastError: '', fallback: true, refreshes: 0, failures: 0 };
    writeFileSync(mirrorStatePath(stateRoot), JSON.stringify(state));
    const modulePath = resolve(import.meta.dir, 'mirror.ts');
    const policyPath = resolve(import.meta.dir, 'policy.ts');
    const repo = resolve(import.meta.dir, '../../..');
    const script = `
      import { refreshOnce, readMirrorState } from ${JSON.stringify(modulePath)};
      import { ghProxyPolicyPath, parseGhProxyPolicy } from ${JSON.stringify(policyPath)};
      import { readFileSync, appendFileSync } from 'node:fs';
      const root = ${JSON.stringify(stateRoot)};
      const d = {stateRoot: root, policy: parseGhProxyPolicy(readFileSync(ghProxyPolicyPath(${JSON.stringify(repo)}), 'utf8')), now: Date.now, sleep: () => {}, git: args => {
        if (args.includes('fetch')) { appendFileSync(${JSON.stringify(join(root, 'fetches'))}, process.pid+'\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); }
        return {status: 0, stdout:'', stderr:''};
      }};
      console.log(JSON.stringify(refreshOnce(d, readMirrorState(root)).result));
    `;
    const children = Array.from({ length: 20 }, () => Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' }));
    const results = await Promise.all(children.map(async child => ({ code: await child.exited, stdout: await new Response(child.stdout).text(), stderr: await new Response(child.stderr).text() })));
    expect(results.map(r => ({code:r.code, stderr:r.stderr}))).toEqual(Array.from({length: 20}, () => ({code:0, stderr:''})));
    expect(results.map(r => JSON.parse(r.stdout)).filter(r => r.fetched)).toHaveLength(1);
    expect(readFileSync(join(root, 'fetches'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(readFileSync(mirrorStatePath(stateRoot), 'utf8')).refreshes).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
