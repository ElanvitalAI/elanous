import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-64778-PROOF',
  title: 'Dependency probe failures remain failures',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'device');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'typst'), '#!/bin/sh\necho typst 0.14.0\n', { mode: 0o755 });
    // Intercept only the renderer import in the Python child; Bun still runs the real test file.
    writeFileSync(join(root, 'sitecustomize.py'), `import os, sys, importlib.abc
class Device(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, fullname, path=None, target=None):
        if fullname == 'render_app_docs':
            return __import__('importlib').util.spec_from_loader(fullname, self)
    def create_module(self, spec): return None
    def exec_module(self, module):
        mode = os.environ['BOOKFORGE_DEVICE']
        if mode == 'import': raise RuntimeError('synthetic import failure')
        def check():
            if mode == 'check': raise RuntimeError('synthetic check failure')
            return 'Python packages PyMuPDF and markdown-it-py are required: python3 -m pip install pymupdf markdown-it-py'
        module.check_dependencies = check
sys.meta_path.insert(0, Device())
`);
    const test = resolve('src/graph-runner/capability-providers/bookforge-app-docs.test.ts');
    for (const mode of ['import', 'check', 'missing']) {
      const result = spawnSync(process.execPath, ['test', test, '--test-name-pattern', 'architecture-pdf'], {
        encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, PYTHONPATH: root, BOOKFORGE_DEVICE: mode },
      });
      const output = result.stdout + result.stderr;
      ctx.recorder.event('bookforge.probe', { mode, status: result.status, output });
      if (mode === 'missing') {
        if (result.status !== 0 || !output.includes('2 skip')) return { ok: false, diff: `missing dependency did not skip both tests: ${output}` };
      } else if (result.status === 0 || !output.includes(`synthetic ${mode} failure`) || output.includes('2 skip')) {
        return { ok: false, diff: `${mode} error was not surfaced: ${output}` };
      }
    }
    return { ok: true };
  },
}];
