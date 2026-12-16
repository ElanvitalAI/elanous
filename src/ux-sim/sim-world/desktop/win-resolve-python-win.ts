import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolvePython } from '../../../python/resolve-python.js';
import type { SimWorldScenario } from '../types.js';

const { fixture } = Bun.YAML.parse(readFileSync(new URL('../../worlds/packs/desktop/win-resolve-python-win.yaml', import.meta.url), 'utf8')) as {
  fixture: { home: string; venv: string; declared: string; pinned: string; empty: string; search: string; onPath: string; version: [number, number, number] };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-RESOLVE-PYTHON-WIN',
  title: 'Windows finds a working Python on Path when the venv is missing and pyenv-win is broken',
  async run(ctx) {
    const { home, venv, declared, pinned, empty, search, onPath, version } = fixture;
    const checked: string[] = [];
    const probes: string[] = [];
    const result = resolvePython({
      platform: 'win32', home, declared, env: { Path: search } as Partial<NodeJS.ProcessEnv> as NodeJS.ProcessEnv, readdir: () => [],
      exists(path) {
        checked.push(path);
        return path === pinned || path === onPath;
      },
      probePath(path) {
        probes.push(path);
        return { version: path === onPath ? version : null, missing: [] };
      },
      runUv: () => ({ status: 1, stdout: '' }),
    });
    ctx.recorder.event('win32.python.discovery', { checked, probes, result });
    assert.deepEqual(checked, [venv, pinned, empty, onPath]);
    assert.deepEqual(probes, [pinned, onPath]);
    assert.deepEqual(result, { path: onPath, source: 'path' });
    return { ok: true };
  },
}];
