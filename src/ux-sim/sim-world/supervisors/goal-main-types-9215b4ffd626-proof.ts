import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chatWatch } from '../../../domains/chat-watch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-9215B4FFD626-PROOF',
  title: 'Chat watch declarations retain named observation types',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const source = join(repo, 'src/domains/chat-watch.ts');
    const output = join(ctx.universeRoot, 'declarations');
    mkdirSync(output, { recursive: true });
    const compiler = spawnSync(join(repo, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--declaration', '--emitDeclarationOnly', '--skipLibCheck',
      '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler',
      '--types', 'bun-types', '--outDir', output, source,
    ], { cwd: repo, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
    if (compiler.error || compiler.signal || compiler.status === null) {
      return { ok: false, diff: `declaration compiler unavailable: ${compiler.error?.message ?? compiler.signal}` };
    }
    const diagnostics = `${compiler.stdout}\n${compiler.stderr}`.split('\n').filter(line => line.trim());
    const baseline = 'src/display/coordinator.ts(2504,40): error TS2871: This expression is always nullish.';
    const unexpected = diagnostics.filter(line => line !== baseline);
    if ((compiler.status !== 0 && !(compiler.status === 2 && diagnostics.length === 1 && diagnostics[0] === baseline)) || unexpected.length) {
      return { ok: false, diff: `declaration compiler failed (${compiler.status}): ${diagnostics.join(' | ')}` };
    }
    const declaration = readFileSync(join(output, 'src/domains/chat-watch.d.ts'), 'utf8');
    assert.match(declaration, /export declare function chatWatch\(/);
    assert.match(declaration, /export declare function dispatchChatWatch\(/);
    assert.match(declaration, /Observation/);
    const deps = { stateDir: ctx.universeRoot, now: () => new Date('2026-12-07T03:00:00Z') };
    const add = chatWatch({ verb: 'add', target: 'https://example.invalid/status', until: '2026-12-07T04:00:00Z' }, 'scene-chat', deps);
    assert.equal(add.card?.target, 'https://example.invalid/status');
    const list = chatWatch({ verb: 'list' }, 'scene-chat', deps);
    assert.equal(list.watches?.length, 1);
    assert.equal(list.watches?.[0]?.status, 'active');
    assert.deepEqual(chatWatch({ verb: 'list' }, 'other-chat', deps), { watches: [] });
    ctx.recorder.event('chat-watch.declarations', { emitted: true, targetDiagnostics: 0, unrelatedBaseline: diagnostics });
    return { ok: true };
  },
}];
