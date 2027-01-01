import { expect, test } from 'bun:test';
import { startAppService, type StartAppServiceInput } from '../nexus/apps/app-service-runtime.js';

test.skipIf(process.platform !== 'linux')('a made app is not started on Linux, and nothing is asked or looked at before that', async () => {
  let checks = 0;
  const input = {
    sealed: { ownerId: 'owner-a', runId: 'run-a' }, ownerId: 'owner-a', runId: 'run-a',
    stillAuthorized: () => { checks++; return true; },
  } as unknown as StartAppServiceInput;
  await expect(startAppService(input)).rejects.toThrow('app service refused: made apps do not run on Linux yet');
  expect(checks).toBe(0);
});
