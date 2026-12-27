import { expect, test } from 'bun:test';
import { loadExportConfig, selectExportFiles } from './public-export.js';

test('desktop launch scene and its pack stay together outside the public export', () => {
  const files = [
    'src/ux-sim/sim-world/ops/rtcu-app-launch-and-focus.ts',
    'src/ux-sim/worlds/packs/ops/rtcu-app-launch-and-focus.yaml',
    'src/ux-sim/worlds/expect/ops/rtcu-app-launch-and-focus.json',
    'src/ux-sim/sim-world/types.ts',
  ];
  expect(selectExportFiles(files, loadExportConfig(process.cwd()), process.cwd())).toEqual([
    'src/ux-sim/sim-world/types.ts',
  ]);
});
