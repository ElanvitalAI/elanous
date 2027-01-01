// HELD-SERVER-EMPTIES-ITS-BIN · synthetic home and folders, the real deleter (scripts/land/discard.sh) and the real clean-up command.
// S: 12-29 four check servers stood closed for a full disk. C: what checks throw away was only deleted when the next check ended, and a closed
// server gets none; the deleting process itself had been cut off. Q: does the clean-up of a closed server give that disk back, and nothing else?
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handWorktreeAgeGc } from '../../../kit/hand-workspace/cli.js';
import { emptyCheckBin } from '../../../kit/reap/check-bin.js';
import { liveHandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const until = async (met: () => boolean) => { for (let i = 0; i < 200 && !met(); i++) await Bun.sleep(50); return met(); };
const GONE = '999999999', YES = 'host-room.yaml#clean=1';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HELD-SERVER-EMPTIES-ITS-BIN', title: 'The clean-up of a server closed for its disk deletes what finished checks threw away, and only that',
  async run(ctx) {
    const write = process.stdout.write, writeErr = process.stderr.write, path = process.env.PATH;
    try {
      // The deleter waits while another check of the server unpacks. This server has none: `ps` answers so, whatever really runs here.
      const tools = join(ctx.universeRoot, 'tools'); mkdirSync(tools, { recursive: true });
      writeFileSync(join(tools, 'ps'), '#!/bin/sh\n[ "$1" = -A ] && exit 0\nexec /bin/ps "$@"\n'); chmodSync(join(tools, 'ps'), 0o755);
      process.env.PATH = `${tools}:${path ?? ''}`;
      const world = (name: string) => {
        const home = join(ctx.universeRoot, name, 'home'), tmp = join(ctx.universeRoot, name, 'tmp'), bin = join(tmp, '.eln-discard'), d = join(home, '.cache/eln-discard');
        for (const p of [bin, join(d, 'roots'), join(d, 'lock')]) mkdirSync(p, { recursive: true });
        writeFileSync(join(d, 'roots/1'), `${bin}\n`); writeFileSync(join(d, 'lock/pid'), GONE); // the deleter was cut off
        const folder = (at: string, id: string) => { mkdirSync(join(at, id, 'a'), { recursive: true }); writeFileSync(join(at, id, 'a/f'), id); };
        return { home, tmp, bin, d, folder, left: () => readdirSync(bin).length, empty: () => readdirSync(bin).length === 0 && !existsSync(join(d, 'lock')) };
      };
      const gc = async (home: string, o: { apply?: boolean; allowedBy?: string }) => {
        let text = '';
        process.stdout.write = ((s: string | Uint8Array) => { text += String(s); return true; }) as typeof write; process.stderr.write = (() => true) as typeof writeErr;
        try {
          await handWorktreeAgeGc({ ...o, json: true, hqHost: 'sim-hq' }, { home, root: join(home, 'elanous-hq/hands'), host: 'sim-check-server',
            source: { openHeads: () => new Set(), cwds: () => [] }, deps: { ...liveHandWtAgeDeps, busyPaths: () => [] } });
        } finally { process.stdout.write = write; process.stderr.write = writeErr; }
        return (JSON.parse(text) as { checkBin?: unknown }).checkBin;
      };

      // C1 no check runs and the last deleter is dead: the clean-up empties the bin. A folder beside it that nobody threw away stays.
      const held = world('held'); held.folder(held.bin, 'one'); held.folder(held.bin, 'two'); held.folder(held.tmp, 'elanous-gate-remote-running');
      assert.deepEqual(await gc(held.home, { apply: true, allowedBy: YES }), { folders: 2, started: true });
      assert.ok(await until(held.empty), 'the bin is empty and the lock is free');
      assert.equal(readFileSync(join(held.tmp, 'elanous-gate-remote-running/a/f'), 'utf8'), 'elanous-gate-remote-running');
      ctx.recorder.event('bin.emptied', { folders: 2 });

      // C2 a preview, and a pass without the switch, start nothing
      const off = world('off'); off.folder(off.bin, 'one');
      assert.deepEqual([await gc(off.home, {}), await gc(off.home, { apply: true }), off.left()], [undefined, undefined, 1]);

      // E1 a written-down place that is not a bin is left alone
      const odd = world('odd'); odd.folder(odd.tmp, 'work'); writeFileSync(join(odd.d, 'roots/1'), `${join(odd.tmp, 'work')}\n`);
      assert.deepEqual([emptyCheckBin(odd.home), existsSync(join(odd.tmp, 'work/a/f'))], [{ folders: 0, started: false }, true]);
      // E2 a server that never ran a check
      assert.deepEqual(emptyCheckBin(join(ctx.universeRoot, 'new')), { folders: 0, started: false });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'src/kit/reap/check-bin.ts'); }
    finally { process.stdout.write = write; process.stderr.write = writeErr; if (path === undefined) delete process.env.PATH; else process.env.PATH = path; }
  },
}];
