import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWindowsAppHost, nativeFallbackPolicy, nativePaths } from '../../../../apps/desktop/src/first-run-win-native.js';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

export function bridgeFixture(root: string) {
  const localAppData = join(root, 'Local');
  const host = createWindowsAppHost({ policy: firstRunPolicy(), localAppData, home: root });
  const { stateDir } = nativePaths(localAppData, root);
  const marker = join(stateDir, nativeFallbackPolicy().markerFile);
  mkdirSync(stateDir, { recursive: true });
  return {
    host,
    setNative(on: boolean) {
      if (on) writeFileSync(marker, JSON.stringify({ mode: 'native' }));
      else rmSync(marker, { force: true });
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-PATH-BRIDGE',
    title: 'Open Folder as Project preserves the daemon folder and chat cwd on both Windows roads',
    async run(ctx) {
      // Only this child receives the Windows path/filesystem seam. The runner and other tests keep their OS bindings.
      const child = Bun.spawn(sceneChildTestCommand([join(import.meta.dir, 'win-native-path-bridge.sim.test.ts')]), {
        env: { ...sceneChildTestEnv(), ELANOUS_SIM_WIN_PATH_CHILD: '1' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const [stdout, stderr, status] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      assert.equal(status, 0, stderr + stdout);
      const evidence = stdout.split('\n').find((line) => line.startsWith('project-path-bridge '));
      assert.ok(evidence, 'child recorded persisted project paths and chat cwd');
      ctx.recorder.event('desktop.win-native-path-bridge', JSON.parse(evidence.slice('project-path-bridge '.length)));
      return { ok: true };
    },
  },
  {
    id: 'WIN-NATIVE-PATH-BRIDGE-EDGES',
    title: 'Windows local-drive paths preserve Korean names, spaces and long paths',
    async run(ctx) {
      const root = mkdtempSync(join(tmpdir(), 'win-path-edges-'));
      try {
        const { host, setNative } = bridgeFixture(root);
        setNative(true);
        assert.equal(host.mode(), 'native');
        assert.equal(host.pathForDaemon('C:/Users/홍길동/문서/proj/'), 'C:\\Users\\홍길동\\문서\\proj');
        assert.equal(host.pathForDaemon('C:/Users/u/My Projects/proj'), 'C:\\Users\\u\\My Projects\\proj');
        const segment = 'abcdefghijklmnopqrstuvwxyz'.repeat(5);
        const longPath = `C:\\Users\\u\\${segment}\\${segment}\\proj`;
        assert.ok(longPath.length > 260);
        assert.equal(host.pathForDaemon(longPath), longPath);
        for (const rejected of ['C:\\Users\\u\\..\\proj', 'C:\\Users\\u\\pro\0j', 'C:proj', '\\\\server\\share\\p']) {
          assert.equal(host.pathForDaemon(rejected), null, JSON.stringify(rejected));
        }
        ctx.recorder.event('desktop.win-native-path-bridge.edges', {
          longPathLength: longPath.length,
          unc: 'refused: this bridge requires a local drive path',
        });
        return { ok: true };
      } finally { rmSync(root, { recursive: true, force: true }); }
    },
  },
];
