import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chatWatch } from '../../../domains/chat-watch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-TYPECHECK-D60E56CAFEFA-PROOF',
  title: 'The chat watch keeps its declared types',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const out = join(ctx.universeRoot, 'declarations');
    mkdirSync(out, { recursive: true });
    const compiler = spawnSync(join(repo, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--declaration', '--emitDeclarationOnly', '--skipLibCheck',
      '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler',
      '--types', 'bun-types', '--outDir', out, join(repo, 'src/domains/chat-watch.ts'),
    ], { cwd: repo, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
    if (compiler.error || compiler.signal || (compiler.status !== 0 && compiler.status !== 1 && compiler.status !== 2)) {
      return { ok: false, diff: `compiler unavailable: ${compiler.error?.message ?? compiler.signal ?? compiler.status}` };
    }
    const diagnostics = `${compiler.stdout}\n${compiler.stderr}`.split('\n').filter(Boolean);
    if (compiler.status !== 0 && diagnostics.length === 0) return { ok: false, diff: 'compiler failed without diagnostics' };
    const target = diagnostics.filter(line => /src[\\/]domains[\\/]chat-watch\.ts\(.*error TS\d+/.test(line));
    assert.deepEqual(target, [], `chat-watch declaration errors: ${target.join(' | ')}`);
    const declaration = readFileSync(join(out, 'src/domains/chat-watch.d.ts'), 'utf8');
    assert.match(declaration, /export declare function chatWatch\(/);
    assert.match(declaration, /Observation/);
    assert.deepEqual(chatWatch({ verb: 'list' }, 'scene-chat', { stateDir: join(ctx.universeRoot, 'watches') }), { watches: [] });
    ctx.recorder.event('chat-watch.types', { targetDiagnostics: target, otherDiagnostics: diagnostics });
    return { ok: true };
  },
}];
