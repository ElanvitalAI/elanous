import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deepStrictEqual, ok } from 'node:assert/strict';
import {
  browserEngineVersions, parseToolbarCommand, readPinnedElectronVersion, splitLayout,
} from '../../../../apps/desktop/src/browser-pane-policy.js';
import type { SimWorldScenario } from '../types.js';

function checkPolicyGraph() {
  const root = join(import.meta.dir, '../../../../apps/desktop/src');
  const scanner = new Bun.Transpiler({ loader: 'ts' });
  const active = new Set<string>();
  const visited = new Set<string>();
  function visit(file: string) {
    ok(!active.has(file), `Circular browser dependency at ${file}`);
    if (visited.has(file) || !file.endsWith('.ts')) return;
    active.add(file);
    for (const { path } of scanner.scanImports(readFileSync(file, 'utf8'))) {
      if (path.startsWith('.')) visit(Bun.resolveSync(path, dirname(file)));
    }
    active.delete(file);
    visited.add(file);
  }
  const policy = join(root, 'browser-pane-policy.ts');
  visit(policy);
  for (const name of ['browser-toolbar-command.ts', 'browser-engine-versions.ts', 'browser-pane-layout.ts']) {
    ok(visited.has(join(root, name)), `Policy must use ${name}`);
  }
  const lines = readFileSync(policy, 'utf8').split('\n').length - 1;
  ok(lines < 603, 'Policy should be smaller than the original 603 lines');
  return { lines, modules: visited.size };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-BROWSER-PANE-POLICY-7598E6',
  title: 'Browser toolbar, layout and engine checks survive the policy split',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const manifest = join(ctx.universeRoot, 'package.json');
    writeFileSync(manifest, JSON.stringify({ devDependencies: { electron: ' ^40.1.0 ' } }));
    const engine = browserEngineVersions({ electron: '40.2.1', chrome: '144.0' }, readPinnedElectronVersion(manifest));
    deepStrictEqual(engine, { electron: '40.2.1', chromium: '144.0', pinnedElectron: '^40.1.0', matchesPin: true });
    writeFileSync(manifest, '{');
    deepStrictEqual(readPinnedElectronVersion(manifest), null);
    deepStrictEqual(parseToolbarCommand('elanous-browser://tabmove?u=2-0'), { cmd: 'tabmove', from: 2, to: 0 });
    deepStrictEqual(parseToolbarCommand('elanous-browser://tabmove?u=-1-0'), null);
    deepStrictEqual(parseToolbarCommand('https://tabmove?u=2-0'), null);
    const layout = splitLayout({ width: 600, height: 30 }, {
      widthRatio: 0.5, minAppWidthPx: 370, minBrowserWidthPx: 280, toolbarHeightPx: 40,
    });
    deepStrictEqual(layout, {
      app: { x: 0, y: 0, width: 370, height: 30 },
      toolbar: { x: 370, y: 0, width: 230, height: 30 },
      page: { x: 370, y: 30, width: 230, height: 0 },
    });
    ctx.recorder.event('browser.policy.split', { ...checkPolicyGraph(), engine, layout });
    return { ok: true };
  },
}];
