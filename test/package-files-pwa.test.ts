import { beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { npmPackFiles, pwaPackageGaps } from '../src/ux-sim/sim-world/ops/pwa-build-package-resolve.js';

// A published install runs `nexus build` relative to the installed bin and
// expects the sibling apps/pwa package to be present. Ask the package manager
// for its real file list so this contract follows package.json `files` rules.
setDefaultTimeout(180_000);

const root = resolve(import.meta.dir, '..');

let packed: Set<string>;
beforeAll(async () => {
  const cache = mkdtempSync(join(tmpdir(), 'pwa-pack-cache-'));
  try {
    packed = await npmPackFiles(root, cache);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test('the npm package includes the PWA package and build entry points', () => {
  for (const id of ['chat-first-answer', 'simple-and-full-view', 'browser-open-and-back', 'terminal-type-korean']) expect(packed.has(`graphs/test-playbooks/${id}.yaml`)).toBe(true);
  expect(packed.has('apps/pwa/package.json')).toBe(true);
  expect(packed.has('apps/pwa/scripts/static-generation.ts')).toBe(true);
  expect(packed.has('apps/pwa/next.config.ts')).toBe(true);
  expect(packed.has('apps/pwa/src/app/page.tsx')).toBe(true);
  // concept-3up.ts is not asked for here: it is paid studio code, and only its own private scene read it from the package.
  // The installed sim CLI dynamically loads desktop scenes, including their runtime assets.
  expect(packed.has('apps/desktop/src/atelier-app/app-shell.ts')).toBe(true);
  expect(packed.has('apps/desktop/src/atelier-app/first-run.html')).toBe(true);
  expect(packed.has('apps/desktop/src/booth-studio/fixtures/golden-v1/01-reception-counter.jpg')).toBe(true);
  expect(packed.has('apps/pwa/src/components/inside/InsidePage.browser-test-support.ts')).toBe(false);
  expect(packed.has('apps/pwa/src/lib/testing/restore-module-mocks.ts')).toBe(false);
  expect(packed.has('apps/pwa/src/test-devices/graph-design-replay.ts')).toBe(true);
  expect(packed.has('apps/pwa/src/test-devices/fake-fetch.ts')).toBe(false);
  expect(packed.has('apps/pwa/src/test-devices/mock-nexus-pwa-journey.tsx')).toBe(false);
  expect([...packed].some((path) => path.startsWith('apps/pwa/') && /\.test\.[^/]+$/.test(path))).toBe(false);
});

test('the npm package includes the PWA relative import graph', () => {
  const { visited, missing } = pwaPackageGaps(root, packed);
  expect(visited.has('apps/desktop/src/design/live-preview.ts')).toBe(true);
  expect(missing).toEqual([]);
});

test('PWA repository staging links only directories without TypeScript sources', () => {
  const staging = readFileSync(resolve(root, 'apps/pwa/scripts/static-generation.ts'), 'utf8');
  const linkedDirectories = [...staging.matchAll(/linkStagedRepoDirectory\(repoRoot, stagedRepo, '([^']+)'\)/g)]
    .map(([, directory]) => directory!);
  expect(linkedDirectories).toContain('graphs/hands');
  expect(linkedDirectories).toContain('catalog');
  const linkedTypeScript = linkedDirectories.flatMap((directory) =>
    readdirSync(resolve(root, directory), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => directory + '/' + file));
  expect(linkedTypeScript).toEqual([]);
});

test('jsdom is installed at runtime while its declarations remain development-only', () => {
  const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  expect(manifest.dependencies.jsdom).toBeDefined();
  expect(manifest.devDependencies['@types/jsdom']).toBeDefined();
  expect(manifest.dependencies['@types/jsdom']).toBeUndefined();
  expect(manifest.optionalDependencies?.['@types/jsdom']).toBeUndefined();
  expect([...packed].some((path) => path.split('/').includes('node_modules'))).toBe(false);
});
