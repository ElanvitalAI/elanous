import { expect, test } from 'bun:test';
import { simCli } from '../../in-process-cli.js';

for (const scene of ['SIX-WAYS-BOTS-IN-A-ROOM-TAKE-SIDES', 'SIX-WAYS-BOTS-IN-A-ROOM-TAKE-SIDES-REST-OPEN']) {
  test(`shipped room scene ${scene} passes its pack and expectations`, async () => {
    const result = await simCli(['sim', 'run', `rooms/${scene}`, '--cell', scene], { mode: 'spawn', allowPaths: [['sim', 'run']] });
    const output = result.stdout + result.stderr;
    expect(result.exitCode, output).toBe(0);
    expect(output).toContain(`GREEN rooms:rooms/${scene}`);
    expect(output).toContain('pass 5/5');
  }, 60000);
}
