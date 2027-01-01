import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startBrainRelay } from '../../../llm/brain-relay/serve.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-SERVES-THE-RELAY-STATION-REST-OPEN',
  title: 'The shipped relay stores a valid checkpoint baton',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'baton-repository');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    git('commit', '--allow-empty', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'work.txt'), 'checkpoint work\n');
    git('add', 'work.txt');
    git('commit', '-qm', 'work');
    const head = git('rev-parse', 'HEAD');
    const bundle = join(ctx.universeRoot, 'baton.bundle');
    git('bundle', 'create', bundle, 'HEAD', `^${base}`);
    const safeBundle = readFileSync(bundle).toString('base64');
    writeFileSync(join(repo, 'example.txt'), `ghp_${'0'.repeat(30)}\n`);
    git('add', 'example.txt');
    git('commit', '-qm', 'synthetic key');
    const keyHead = git('rev-parse', 'HEAD');
    const keyBundle = join(ctx.universeRoot, 'key.bundle');
    git('bundle', 'create', keyBundle, 'HEAD', `^${base}`);
    const token = 'synthetic-spot-lease-token';
    const relay = await startBrainRelay({ hostname: '127.0.0.1', port: 0, allowLoopback: true, advertise: null,
      token: 'synthetic-hq-master-token', peerAddress: () => '100.64.0.42',
      spotKey: (bearer, peer) => bearer === token && peer === '100.64.0.42' ? { backends: ['claude'] } : null });
    try {
      const baton = { capsule: 'spot-relay-1', goal: 'G1', batch: 'batch-1', base, head, bundleBase64: safeBundle };
      // source: src/llm/brain-relay/relay-station.ts default maxBytes
      const oversized = Buffer.alloc(8 * 1024 * 1024 + 1).toString('base64');
      const cases = [
        { name: 'store', request: baton, status: 200, storedName: 'relay-station/G1/batch-1/1.bundle', already: false },
        { name: 'repeat', request: baton, status: 200, storedName: 'relay-station/G1/batch-1/1.bundle', already: true },
        { name: 'other-goal', request: { ...baton, goal: 'G2' }, status: 403, code: 'wrong-goal' },
        { name: 'earlier-batch', request: { ...baton, batch: 'batch-0' }, status: 409, code: 'stale-batch' },
        { name: 'oversized', request: { ...baton, bundleBase64: oversized }, status: 413, code: 'oversized' },
        { name: 'unknown-base', request: { ...baton, base: '9'.repeat(40) }, status: 400, code: 'unknown-base' },
        { name: 'embedded-key', request: { ...baton, head: keyHead, bundleBase64: readFileSync(keyBundle).toString('base64') }, status: 400, code: 'key-detected' },
      ];
      const failures: string[] = [];
      for (const test of cases) {
        const response = await relay.handle(new Request('http://relay.invalid/v1/brain/relay/station', {
          method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(test.request),
        }));
        const body = await response.json() as { ok?: boolean; storedName?: string; already?: boolean; error?: { code?: string } };
        ctx.recorder.event('relay-station.response', { name: test.name, status: response.status, body });
        if (response.status !== test.status || (test.code !== undefined && body.error?.code !== test.code) ||
          (test.storedName !== undefined && (body.ok !== true || body.storedName !== test.storedName || body.already !== test.already))) {
          failures.push(`${test.name}: expected ${test.status} ${test.code ?? test.storedName}, got ${response.status} ${body.error?.code ?? body.storedName}`);
        }
      }
      if (failures.length) return simWorldFailure(failures.join('; '), 'shipped relay does not serve the station baton');
      return simWorldFailure('station-disabled and unresponsive fallback through the shipped caller is not available');
    } finally {
      relay.stop();
    }
  },
}];
