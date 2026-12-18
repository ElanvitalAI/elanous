import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

test('loading Windows doctor capabilities does not load the vault backend on non-Windows', () => {
  const modulePath = resolve(import.meta.dir, 'cli/doctor-win-native-caps.ts');
  const script = `
    const seen = [];
    Bun.plugin({ name: 'trace', setup(build) {
      build.onLoad({ filter: /file-backend\\.ts$/ }, args => {
        seen.push(args.path);
        return { contents: require('node:fs').readFileSync(args.path, 'utf8'), loader: 'ts' };
      });
    }});
    const { doctorWinNativeCaps } = await import(${JSON.stringify(modulePath)});
    doctorWinNativeCaps({ platform: 'linux', env: {} });
    console.log(JSON.stringify(seen));
  `;
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout.trim())).toEqual([]);
});
