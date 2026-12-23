import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

/** CLEAR-SUITE-83D989C55718: the named finding is the registry bindings suite.
 *  The original remote run died in beforeEach with ssh rc=97 before any
 *  assertion. This scene re-runs that file in the test universe and is green
 *  only when every test in the file passes, including channelDescription. */
const TEST_FILE = 'test/nexus-registry-bindings.test.ts';

export function suiteIsGreen(status: number | null, output: string): boolean {
  const lines = output.split(/\r?\n/);
  const passes = lines.filter(line => line.startsWith('(pass) '));
  return status === 0
    && lines.some(line => /^\s*41 pass\s*$/.test(line))
    && lines.some(line => /^\s*0 fail\s*$/.test(line))
    && !lines.some(line => /^\s*[1-9]\d* skip\b|^\(skip\)/.test(line))
    && passes.length === 41
    && passes.some(line => line.includes('listChannels · summary view > description set via setChannelDescription surfaces in list'))
    && passes.some(line => line.includes('HTTP /v1/registry/bindings > channelDescription set via POST surfaces in list'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-SUITE-83D989C55718-PROOF',
  title: 'C1 E1 U1 · nexus registry bindings suite is green, including channelDescription',
  async run(ctx) {
    const root = process.cwd();
    const file = join(root, TEST_FILE);
    if (!existsSync(file)) return { ok: false, diff: `missing ${TEST_FILE}` };
    const result = spawnSync(process.execPath, ['test', TEST_FILE], {
      cwd: root,
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env },
    });
    const out = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const failLine = out.split('\n').find(line => /^\s*\d+ fail\b/.test(line) && !/^\s*0 fail\b/.test(line));
    const passLine = out.split('\n').find(line => /^\s*\d+ pass\b/.test(line));
    ctx.recorder.event('clear-suite.registry-bindings', {
      status: result.status,
      signal: result.signal,
      passLine: passLine ?? null,
      failLine: failLine ?? null,
    });
    if (!suiteIsGreen(result.status, out)) {
      return { ok: false, diff: `bun test rc=${result.status} signal=${result.signal ?? ''} ${failLine ?? passLine ?? 'no summary'}` };
    }
    return { ok: true };
  },
}];
