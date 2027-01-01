import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const opsDir = resolve(root, 'src/ux-sim/sim-world/ops');
const testFile = readdirSync(opsDir).find(name => name.startsWith('spot-nexus-') && name.endsWith('-tag-path-allow.sim.test.ts'));
if (!testFile) throw new Error('Missing spot Nexus scanner test');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-48406FD7EA',
  title: 'Port scanner tests exercise a port, not incidental digits',
  async run(ctx) {
    // This is a contract about test assertions themselves, so inspect those two test bodies.
    const source = readFileSync(resolve(opsDir, testFile), 'utf8');
    const names = [
      'ops scenario source does not introduce a daemon port literal',
      'supervisor proof source remains safe for the daemon port gate',
    ];
    for (const name of names) {
      const start = source.indexOf(`test('${name}'`);
      const end = source.indexOf('\n});', start);
      if (start < 0 || end < 0) return simWorldFailure(`missing test: ${name}`, 'test contract');
      const body = source.slice(start, end);
      if (body.includes('scanDaemonPortSource(mutated)')) return simWorldFailure(`incidental digits required: ${name}`, 'test contract');
      if (!body.includes(".toContain('const port = 31" + "415;')")) return simWorldFailure(`real port not checked: ${name}`, 'test contract');
    }
    // Run the real Bun tests against the real scanner; only the temporary directory is isolated.
    const result = Bun.spawnSync([process.execPath, 'test', resolve(opsDir, testFile)], {
      cwd: root, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe',
    });
    if (result.exitCode !== 0) return simWorldFailure(result.stderr.toString(), 'scanner tests failed');
    const output = result.stderr.toString() + result.stdout.toString();
    if (!/\b[1-9]\d* pass\b/.test(output) || !/\b0 fail\b/.test(output)) return simWorldFailure(output, 'the full existing test file must pass');
    ctx.recorder.event('scanner.test.contract', { tests: names, result: 'pass' });
    return { ok: true };
  },
}];
