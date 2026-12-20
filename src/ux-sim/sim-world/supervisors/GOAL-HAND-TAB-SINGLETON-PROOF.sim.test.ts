import { warmLocalChatSession, closeAllLocalChatSessions } from '../../../tui-client/local-chat-turn.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-HAND-TAB-SINGLETON-PROOF.js';

test('supervisors/GOAL-HAND-TAB-SINGLETON-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hand-tabs-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 7 } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test.skipIf(process.platform !== 'linux')('passive close reaps the REPL and stops a double fork with setsid and inherited pipes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'passive-reap-'));
  const cli = join(dir, 'repl.ts'), ready = join(dir, 'pids');
  try {
    await Bun.write(cli, `
      import { adoptPassiveDescendants } from '${import.meta.dir}/../../../tui/defunct-reaper.ts';
      adoptPassiveDescendants();
      Bun.spawnSync(['sh', '-c', "setsid sh -c 'echo " + process.pid + " $$ > ${ready}; exec sleep 20' &"], { stdout: 'inherit', stderr: 'inherit' });
      setInterval(() => {}, 1000);
    `);
    expect(warmLocalChatSession('passive-reap', cli)).toBe(true);
    for (let i = 0; i < 200 && !(await Bun.file(ready).exists()); i++) await Bun.sleep(10);
    const [parent, orphan] = (await Bun.file(ready).text()).trim().split(' ').map(Number);
    expect((await Bun.file('/proc/' + orphan + '/stat').text()).split(' ')[3]).toBe(String(parent));
    await closeAllLocalChatSessions(true);
    expect(() => process.kill(parent!, 0)).toThrow();
    expect(await Bun.file('/proc/' + orphan + '/stat').text().catch(() => 'gone')).toMatch(/gone|\) Z /);
  } finally { await closeAllLocalChatSessions(true); rmSync(dir, { recursive: true, force: true }); }
}, 15000);
