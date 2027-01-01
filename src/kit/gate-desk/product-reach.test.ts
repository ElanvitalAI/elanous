import { expect, test } from 'bun:test';
import { uncalledFiles } from './product-reach.js';

const uncalled = (tree: Record<string, string>): string[] => uncalledFiles(new Map(Object.entries({ 'bin/app.ts': "import '../src/main.js';", ...tree })));

test('a chain of re-exports, a dynamic import and a require are calls', () => {
  expect(uncalled({ 'src/main.ts': "export * from './index.js'; await import('./lazy.js'); require('./old.js');", 'src/index.ts': "export { a } from './a.js';", 'src/a.ts': '', 'src/lazy.ts': '', 'src/old.ts': '' })).toEqual([]);
});
test('a page, a script with its own start and a program named in a text or a string are entry points', () => {
  expect(uncalled({ 'src/main.ts': "spawn('bun', [join(root, 'src/worker.ts')]);", 'src/worker.ts': '', 'graphs/night.yaml': 'run: bun src/step.ts --all', 'src/step.ts': '', 'src/tool.ts': 'if (import.meta.main) go();',
    'apps/pwa/src/app/home/page.tsx': "import { Box } from '@/ui/box';", 'apps/pwa/src/ui/box.tsx': '', 'packages/x/part.ts': '', 'src/b.ts': '', 'src/c.ts': '#!/usr/bin/env bun\nimport "@elanous/x/part";', 'packages/x/package.json': '{"name": "@elanous/x"}' })).toEqual(['src/b.ts']);
});
test('a folder a program opens by a made-up name is reached; a tool of scenes or of development is not asked', () => {
  expect(uncalled({ 'src/main.ts': 'await import(`./bodies/${id}.js`); await import(`./caps/${a}/${b}.js`);', 'src/bodies/one.ts': "import './deep.js';", 'src/bodies/deep.ts': '', 'src/caps/market/quotes.ts': '', 'src/bodyless.ts': '',
    'src/mission-blueprints/req-v1-1.ts': '', 'scripts/ratchets/rule.ts': '', 'apps/pwa/src/lib/home-scene.tsx': '', 'src/ui/sim-driver.ts': '' })).toEqual(['src/bodyless.ts']);
});
test('a file only an unreached file imports is unreached too; tests, scenes and docs call nothing and are not asked', () => {
  expect(uncalled({ 'src/main.ts': '', 'src/dead.ts': "import { x } from './deeper.js';", 'src/deeper.ts': '', 'src/dead.test.ts': "import './dead.js';", 'src/ux-sim/sim-world/ops/DEAD.ts': "import '../../../dead.js';",
    'src/ux-sim/worlds/packs/ops/DEAD.yaml': 'module: src/dead.ts', 'docs/dead.md': 'src/dead.ts', 'src/a-fixture.ts': '' })).toEqual(['src/dead.ts', 'src/deeper.ts']);
});
test('what only a graph, a manifest, a made import or a page route loads is reached, three of each', () => {
  expect(uncalled({ 'graphs/policies/a.yaml': '# the reader is src/y1.ts\nrun: src/y2.ts', 'graphs/loop/b.yml': 'module: ./y3.js', 'src/y1.ts': '', 'src/y2.ts': '', 'src/y3.ts': '',
    'plugins/p/plugin.json': '{"main":"m1.ts"}', 'plugins/p/m1.ts': '', 'package.json': '{"scripts":{"x":"bun src/m2.ts"}}', 'src/m2.ts': '', 'apps/x/manifest.json': '{"background":{"service_worker":"m3.js"}}', 'apps/x/m3.js': '',
    'src/main.ts': "await import('./d1.js'); (require('./d2.js') as typeof import('./d2.js')).go(); lazy(() => import(\n  /* one chunk */ './d3'\n));", 'src/d1.ts': '', 'src/d2.ts': '', 'src/d3.tsx': '',
    'apps/pwa/src/app/page.tsx': '', 'apps/pwa/src/app/a/[id]/route.ts': '', 'apps/pwa/src/app/a/layout.tsx': '' })).toEqual([]);
});
