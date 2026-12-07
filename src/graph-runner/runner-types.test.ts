import { expect, test } from 'bun:test';

test('adaptive graph and release changes have independent runner contract files', async () => {
  const [core, adaptive, release] = await Promise.all(
    ['runner-types.ts', 'runner-adaptive-types.ts', 'runner-release-types.ts']
      .map(file => Bun.file(new URL(file, import.meta.url)).text()),
  );
  const owners = [
    [adaptive, ['subscriptionActions', 'adaptiveSkippedNodes', 'adaptiveAppBuildNodeAppends', 'growthEvents']],
    [release, ['adaptiveGateReruns', 'inputOverrides', 'releaseGateExecutor']],
  ] as const;
  for (const [source, fields] of owners) {
    for (const field of fields) {
      expect(source).toContain(`  ${field}?:`);
      expect(core).not.toContain(`  ${field}?:`);
    }
  }
});
