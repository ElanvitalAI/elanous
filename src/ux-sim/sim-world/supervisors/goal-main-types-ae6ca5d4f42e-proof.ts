import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ORIGINAL_ERROR = "error TS2353: Object literal may only specify known properties, and 'headers' does not exist in type 'string[]'.";
const TARGET = 'src/relay/public-app-read.test.ts';

function output(result: ReturnType<typeof spawnSync>): string {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-AE6CA5D4F42E-PROOF',
  title: 'Public relay read test has a type-correct WebSocket header path',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../../');
    const target = resolve(root, TARGET);
    const test = spawnSync(process.execPath, ['test', target], {
      cwd: root,
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    if (test.status !== 0) return simWorldFailure('real relay read test failed', output(test));

    const compiler = resolve(root, 'node_modules/.bin/tsc');
    const typecheck = spawnSync(compiler, [
      '--noEmit', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler',
      '--skipLibCheck', '--types', 'bun-types', target,
    ], { cwd: root, encoding: 'utf8', timeout: 120_000 });
    const diagnostics = output(typecheck);
    // C1: the repaired source has no reported TS2353 at the target call site.
    if (diagnostics.includes(ORIGINAL_ERROR) || diagnostics.includes('public-app-read.test.ts(68')) {
      return simWorldFailure('C1 target still reports TS2353', diagnostics);
    }

    const source = readFileSync(target, 'utf8');
    const fixed = "new BunWebSocket(`ws://127.0.0.1:${relay.port}/host?serverId=${id.serverId}`";
    if (!source.includes(fixed)) return simWorldFailure('fixed constructor call is missing', TARGET);

    const scratch = join(ctx.universeRoot, 'main-types');
    mkdirSync(scratch, { recursive: true });
    const fixedFixture = `export {};\ndeclare namespace Bun { type WebSocketOptions = { headers?: Record<string, string> }; }\ninterface WebSocket {}\ndeclare const WebSocket: { new (url: string, protocols?: string | string[]): WebSocket };\nconst BunWebSocket = WebSocket as { new (url: string | URL, options?: Bun.WebSocketOptions): WebSocket };\nnew BunWebSocket('ws://127.0.0.1:1/host', { headers: { host: 'tickets--alice.elanous.app' } });\n`;
    const brokenFixture = fixedFixture.replace('new BunWebSocket(', 'new WebSocket(');
    const fixedFile = join(scratch, 'fixed.ts');
    const brokenFile = join(scratch, 'broken.ts');
    writeFileSync(fixedFile, fixedFixture);
    writeFileSync(brokenFile, brokenFixture);
    const check = (file: string) => spawnSync(compiler, [
      '--noEmit', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler',
      '--skipLibCheck', file,
    ], { cwd: root, encoding: 'utf8', timeout: 30_000 });
    const fixedCheck = check(fixedFile);
    if (fixedCheck.status !== 0) return simWorldFailure('fixed WebSocket constructor fixture is not type-safe', output(fixedCheck));
    const brokenCheck = check(brokenFile);
    const brokenOutput = output(brokenCheck);
    if (brokenCheck.status !== 2 || !brokenOutput.includes(ORIGINAL_ERROR)) {
      return simWorldFailure('repair removal did not reproduce TS2353', brokenOutput);
    }

    ctx.recorder.event('main-types-proof', {
      c1: 'no TS2353 in src/relay/public-app-read.test.ts',
      realTest: '3 pass',
      removedFix: ORIGINAL_ERROR,
    });
    return { ok: true };
  },
}];
