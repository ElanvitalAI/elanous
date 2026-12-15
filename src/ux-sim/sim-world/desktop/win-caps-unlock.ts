import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { doctorWinNativeCaps } from '../../../cli/doctor-win-native-caps.js';
import { winNativeCaps, type WinNativeCap } from '../../../platform/win-native-caps.js';
import { limitedModeFromHealth, needsWsl } from '../../../ui/windows-limited-mode.js';
import type { SimWorldScenario } from '../types.js';

const defaultSceneDirs = {
  packsDir: fileURLToPath(new URL('../../worlds/packs/desktop/', import.meta.url)),
  expectDir: fileURLToPath(new URL('../../worlds/expect/desktop/', import.meta.url)),
};

const RELEASED_0418 = [
  'install-pwsh7', 'open-project-folder', 'chat-ai', 'vault', 'terminal-workbench',
  'script-shell', 'harness', 'git-worktree', 'automations', 'weave-shell', 'plugin-market', 'updates',
] as const;

const RELEASED_0420 = ['browser', 'dynamic-app-permissions'] as const;

const NEWLY_UNLOCKED = ['harness', 'git-worktree', 'weave-shell', 'plugin-market', ...RELEASED_0420] as const;

export function verifyUnlockedRowScene(
  row: Pick<WinNativeCap, 'id' | 'scene'>,
  dirs: { packsDir: string; expectDir: string } = defaultSceneDirs,
): { id: string; scene: string; slug: string } {
  const slug = row.scene.toLowerCase();
  if (!/^[a-z0-9-]+$/.test(slug)) {
    throw new Error(`${row.id}: invalid scene slug ${row.scene}`);
  }
  const packPath = join(dirs.packsDir, `${slug}.yaml`);
  if (!existsSync(packPath)) {
    throw new Error(`${row.id}: missing scene pack ${slug}.yaml`);
  }
  const pack = parse(readFileSync(packPath, 'utf8')) as { scenarios?: Array<{ id?: unknown }> } | null;
  if (!Array.isArray(pack?.scenarios) || !pack.scenarios.some((entry) => entry?.id === row.scene)) {
    throw new Error(`${row.id}: scene ${row.scene} not registered in ${slug}.yaml`);
  }
  const expectPath = join(dirs.expectDir, `${slug}.json`);
  if (!existsSync(expectPath)) {
    throw new Error(`${row.id}: missing scene expect ${slug}.json`);
  }
  const expectDoc = JSON.parse(readFileSync(expectPath, 'utf8')) as {
    entries?: Record<string, { expect?: unknown }>;
  } | null;
  const expectStatus = expectDoc?.entries?.[`desktop/${row.scene}`]?.expect;
  if (expectStatus !== 'green') {
    throw new Error(`${row.id}: scene desktop/${row.scene} expect is not green (got ${String(expectStatus)})`);
  }
  return { id: row.id, scene: row.scene, slug };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-CAPS-UNLOCK',
    title: 'Native doctor lists only out-of-scope and unproven WSL requirements and cross-verifies every unlocked scene',
    async run(ctx) {
      const env: NodeJS.ProcessEnv = {
        NODE_ENV: 'test',
        ELANOUS_WINDOWS_LIMITED_REASONS: 'policy',
        ELANOUS_LANG: 'en',
      };
      const report = doctorWinNativeCaps({ platform: 'win32', env });
      assert.ok(report?.rows, report?.line);
      const rows = report.rows;
      const required = rows.filter(row => row.status === 'needs-wsl').map(row => row.id);
      const caps = winNativeCaps();
      const expected = caps.filter(cap => cap.status === 'needs-wsl').map(cap => cap.id);
      assert.deepEqual(required, expected);
      assert.equal(report.line, `${expected.length} capabilities need WSL. Turn on WSL for every feature.`);
      for (const id of NEWLY_UNLOCKED) {
        const matched = rows.find(entry => entry.id === id);
        assert.equal(matched?.status, 'ok', id);
      }

      const unlockedRows = caps.filter(cap => (cap.unlock === '0.4.18' || cap.unlock === '0.4.20') && cap.status !== 'needs-wsl');
      assert.deepEqual(unlockedRows.map(cap => cap.id), [...RELEASED_0418, ...RELEASED_0420]);
      const verified = unlockedRows.map(row => verifyUnlockedRowScene(row));

      ctx.recorder.event('win-caps-unlock.doctor', { required, line: report.line, verified: verified.length });
      return { ok: true };
    },
  },
  {
    id: 'WIN-CAPS-UNLOCK-EDGES',
    title: 'Missing or non-green unlocked scenes fail, locked routes stay gated, and out-of-scope rows stay needs-wsl',
    async run(ctx) {
      const message = 'desktop-win-native-caps.yaml: install-pwsh7: invalid scene';
      assert.throws(() => winNativeCaps({
        readFile(path) {
          return readFileSync(path, 'utf8').replace(/^    scene: WIN-NATIVE-INSTALL-PWSH7\r?$/m, '');
        },
      }), { message });

      const caps = winNativeCaps();
      for (const id of RELEASED_0418) {
        const row = caps.find(cap => cap.id === id);
        assert.ok(row, id);
        assert.equal(row.unlock, '0.4.18', id);
        assert.match(row.evidence, /GREEN · PR #\d+/, id);
        assert.ok(row.evidence.includes(row.scene), id);
      }

      const dynamic = caps.find(cap => cap.id === 'dynamic-app-permissions');
      assert.equal(dynamic?.status, 'ok');
      assert.equal(dynamic?.unlock, '0.4.20');
      assert.ok(dynamic);
      verifyUnlockedRowScene(dynamic);

      const browserRow = caps.find(cap => cap.id === 'browser');
      assert.ok(browserRow);
      assert.equal(browserRow.status, 'ok');
      assert.equal(browserRow.unlock, '0.4.20');
      assert.ok(browserRow.evidence.includes('WIN-NATIVE-BROWSER GREEN'));
      assert.deepEqual(verifyUnlockedRowScene({ id: browserRow.id, scene: browserRow.scene }), {
        id: 'browser', scene: 'WIN-NATIVE-BROWSER', slug: 'win-native-browser',
      });

      for (const row of caps.filter(cap => cap.status === 'needs-wsl')) {
        assert.equal(row.unlock, 'out-of-scope', row.id);
      }

      const tempRoot = mkdtempSync(join(tmpdir(), 'win-caps-unlock-edges-'));
      try {
        const packsDir = join(tempRoot, 'packs', 'desktop');
        const expectDir = join(tempRoot, 'expect', 'desktop');
        mkdirSync(packsDir, { recursive: true });
        mkdirSync(expectDir, { recursive: true });
        const fakeRow = { id: 'fake-row', scene: 'WIN-FAKE-RED' };
        writeFileSync(
          join(packsDir, 'win-fake-red.yaml'),
          'schema: 1\nworld: desktop\nscenarios:\n  - id: WIN-FAKE-RED\n    module: fake.ts\n',
        );
        assert.throws(
          () => verifyUnlockedRowScene(fakeRow, { packsDir, expectDir }),
          /fake-row: missing scene expect win-fake-red\.json/,
        );
        writeFileSync(
          join(expectDir, 'win-fake-red.json'),
          JSON.stringify({ schema: 1, entries: { 'desktop/WIN-FAKE-RED': { expect: 'red' } } }),
        );
        assert.throws(
          () => verifyUnlockedRowScene(fakeRow, { packsDir, expectDir }),
          /fake-row: scene desktop\/WIN-FAKE-RED expect is not green \(got red\)/,
        );
        writeFileSync(
          join(packsDir, 'win-fake-red.yaml'),
          'schema: 1\nworld: desktop\nscenarios:\n  - id: OTHER-SCENE\n    module: fake.ts\n',
        );
        writeFileSync(
          join(expectDir, 'win-fake-red.json'),
          JSON.stringify({ schema: 1, entries: { 'desktop/WIN-FAKE-RED': { expect: 'green' } } }),
        );
        assert.throws(
          () => verifyUnlockedRowScene(fakeRow, { packsDir, expectDir }),
          /fake-row: scene WIN-FAKE-RED not registered in win-fake-red\.yaml/,
        );
      } finally {
        rmSync(tempRoot, { recursive: true, force: true });
      }

      const partial = limitedModeFromHealth({
        limitedMode: { reasons: ['policy'], needsWslRoutes: ['/federation'] },
      });
      assert.equal(needsWsl('/federation', partial?.needsWslRoutes), true);
      assert.equal(needsWsl('/agents', partial?.needsWslRoutes), false);

      ctx.recorder.event('win-caps-unlock.release', { released: [...RELEASED_0418], message });
      return { ok: true };
    },
  },
];
