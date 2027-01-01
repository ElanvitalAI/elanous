import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { localDiskFreeMb, rootDiskFreeMb } from '../../../kit/resource-facts/capacity.js';
import { probeHost } from '../../../kit/resource-facts/host-probe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61925-PROOF',
  title: 'Work and root disk readings stay separate',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'proof-61925-home');
    const bin = join(ctx.universeRoot, 'proof-61925-bin');
    mkdirSync(home, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const df = join(bin, 'df');
    writeFileSync(df, `#!/bin/sh\necho 'Filesystem 1024-blocks Used Available Capacity Mounted'\ncase "$2" in */fleet-work) [ "$WORK_KB" != unread ] || exit 1; echo "work 300000000 1 $WORK_KB 1% /data";; *) echo 'root 300000000 1 53477376 1% /';; esac\n`);
    chmodSync(df, 0o755);
    const probe = (workKb: string) => probeHost('proof-worker', { tailnetPresence: () => 'online', ssh: ((_: string, argv: string[]) =>
      spawnSync('sh', ['-c', argv.at(-1)!], { env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, WORK_KB: workKb } })) as unknown as typeof spawnSync }).diskFreeMb;
    const read = (path: string) => {
      if (path.endsWith('/fleet-work')) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return 52224;
    };
    assert.equal(localDiskFreeMb(home, read), 52224);
    assert.equal(probe('0'), 52224);
    mkdirSync(join(home, 'fleet-work'));
    assert.equal(probe('191889408'), 187392);
    assert.equal(probe('0'), 0);
    assert.equal(probe('unread'), null);
    assert.equal(localDiskFreeMb(home, () => { throw new Error('unreadable'); }), null);
    assert.equal(rootDiskFreeMb(() => 52224), 52224);
    assert.equal(rootDiskFreeMb(() => { throw new Error('unreadable'); }), null);
    const brokenHome = join(ctx.universeRoot, 'proof-61925-broken');
    mkdirSync(brokenHome, { recursive: true });
    symlinkSync(join(brokenHome, 'missing'), join(brokenHome, 'fleet-work'));
    assert.equal(localDiskFreeMb(brokenHome, read), null);
    ctx.recorder.event('disk-readings', { fallbackMb: 52224, workMb: 187392, rootMb: 52224 });
    return { ok: true };
  },
}];
