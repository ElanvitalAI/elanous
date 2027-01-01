import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kitPorts, runDutyPlaybook } from '../../../kit/homeostasis/live.js';
import type { HostDisks } from '../../../kit/host-disk.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import type { KitState } from '../../../kit/homeostasis/playbook.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const path = 'graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml';
const opts = { owner: 'guardian', duty: 'disk-pressure', by: 'SIM', degraded: false, forbidArgv: [] };
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DISK-READS-THE-DATA-DISK', title: 'home volume, room policy and HQ shadow',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'disk-scene'); mkdirSync(dir, { recursive: true });
    const oldPath = process.env.PATH, oldHome = process.env.HOME;
    // The real kit port spawns this fake df. Its root filesystem is 7% used; HOME is 184 GB free of 4 TB.
    writeFileSync(join(dir, 'df'), `#!/bin/sh\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n'\nif [ "$2" = / ]; then echo 'system 104857600 7340032 97517568 7% /'; else echo 'data 4194304000 4001366016 192937984 95% /data'; fi\n`, { mode: 0o755 });
    process.env.PATH = `${dir}:${oldPath ?? ''}`; process.env.HOME = dir;
    try {
      const live = kitPorts(ctx.universeRoot);
      let state: KitState = { unreachable: {}, excluded: [] };
      let hold: string | undefined; let doors: string[] = []; let rows: Record<string, unknown>[] = []; let healthCalls = 0; const cards: string[] = [];
      let disk = (): HostDisks | null => live.diskSpace('-'); let hq = false, paid = false;
      const ports = { ...live, hosts: () => [{ host: '-', hq, paid, health: hold ? 'reserved' : 'healthy', note: hold ?? null, holdNote: hold }],
        diskSpace: () => disk(), runDoor: (_h: string, a: readonly string[]) => { doors.push(a.join(' ')); return { ok: true, line: 'simulated' }; },
        setHealth: (_h: string, health: string) => { healthCalls++; hold = health === 'healthy' ? undefined : 'homeostasis:disk-pressure 99%'; return true; },
        readState: () => state, writeState: (s: KitState) => { state = s; }, row: (r: Record<string, unknown>) => rows.push(r), card: (key: string) => { cards.push(key); }, brief: () => {}, note: () => {} };
      const pass = () => {
        const result = runDutyPlaybook('guardian', 'disk-pressure', 'SIM', false, ctx.universeRoot, ports).result;
        if (!result || result.failed.length) throw new Error(`whole result: expected a disk duty result with no failures, observed ${JSON.stringify(result)}`);
      };
      const fail = (expected: string) => simWorldFailure(`whole result: expected ${expected}, observed ${JSON.stringify({ state, hold, doors, rows })}`);
      pass();
      const noticed = rows.some(r => r.op === 'disk.measure' && r.outcome === 'pressure');
      if (!noticed) {
        const observed = JSON.stringify(rows.filter(r => r.op === 'disk.measure').map(r => r.outcome));
        return simWorldFailure(`C1 disk.measure outcomes with the simulated data volume: expected disk pressure noticed, observed ${observed}\u2028U1 disk.measure outcomes with the simulated data volume: expected disk pressure noticed, observed ${observed}`);
      }
      // PR #56220 retired the unscoped `hand workspace gc --apply` door in
      // graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml (enforced by
      // src/kit/homeostasis/homeostasis.test.ts), and PR #56375 removed `--apply`.
      // Assert both the single-door count and the exact `--worktrees` door.
      const hasWorktreeDoor = () => doors.length === 1 && doors[0] === 'hand workspace gc --worktrees';
      if (!hasWorktreeDoor() || !rows.some(r => r.op === 'disk.measure' && r.outcome === 'pressure')) return fail('one worktree door and a pressure measurement');
      doors = []; rows = []; paid = true; disk = () => ({ totalGb: 160, freeGb: 70 }); pass();
      if (doors.length || !rows.some(r => r.op === 'disk.measure' && r.outcome === 'recovered')) return fail('no doors and a recovered measurement');
      hold = 'homeostasis:disk-pressure 99%'; state = { unreachable: {}, excluded: ['-'], heldSince: { '-': new Date(Date.now() - 31 * 60_000).toISOString() } }; rows = []; disk = () => null; healthCalls = 0; pass();
      if (!hold || !state.excluded.includes('-') || doors.length || healthCalls) return fail('hold and exclusion preserved with no doors or health updates');
      if (!cards.includes('host-held:-')) return fail('a host-held notice');
      disk = () => ({ totalGb: 160, freeGb: 70 }); rows = []; pass();
      if (hold || state.excluded.length || !rows.some(r => r.kind === 'hold-release')) return fail('hold and exclusion removed with a hold-release row');
      paid = false; disk = () => ({ totalGb: 4000, freeGb: 20 }); doors = []; rows = []; pass();
      if (!hold || !rows.some(r => r.op === 'disk.after' && r.outcome === 'low')) return fail('a hold and a low disk-after row');
      // The hold ends above the line where disk work is allowed again (local 100, with the margin 110), not above the act line of 200.
      disk = () => ({ totalGb: 4000, freeGb: 109 }); rows = []; pass();
      if (!hold || rows.some(r => r.kind === 'hold-release')) return fail('a hold just under the line where disk work is allowed again');
      disk = () => ({ totalGb: 4000, freeGb: 111 }); doors = []; rows = []; pass();
      if (hold || doors.length || !rows.some(r => r.kind === 'hold-release')) return fail('no hold, a hold-release row and no doors');
      // 12-29: a paid server of 290 GB was ready with 50 GB free and waited two and a half days for 66.
      paid = true; hold = 'homeostasis:disk-pressure 99%'; disk = () => ({ totalGb: 290, freeGb: 43 }); rows = []; pass();
      if (!hold) return fail('a hold at 43 GB, inside the margin of the 40 GB line');
      disk = () => ({ totalGb: 290, freeGb: 50 }); doors = []; rows = []; pass();
      if (hold || !rows.some(r => r.kind === 'hold-release')) return fail('no hold at 50 GB');
      rows = []; pass();
      if (hold || !hasWorktreeDoor()) return fail('no hold and the cleaning door on the next round, under the act line');
      if (hold) return fail('no hold');
      paid = true; hold = 'homeostasis:disk-pressure 99%'; disk = () => ({ totalGb: 100, freeGb: 28 }); rows = []; pass();
      if (!hold || rows.some(r => r.kind === 'hold-release')) return fail('a hold and no hold-release row');
      disk = () => ({ totalGb: 100, freeGb: 34 }); pass();
      if (hold) return fail('no hold');
      // Work on a disk of its own: the shorter of the two decides, and an unread one never ends a hold.
      paid = false; const roomy = { totalGb: 4000, freeGb: 3000 };
      disk = () => ({ ...roomy, work: { totalGb: 4000, freeGb: 20 } }); doors = []; rows = []; pass();
      if (!hold || !hasWorktreeDoor()) return fail('a full work disk beside a roomy home disk: the cleaning door and a hold');
      disk = () => ({ ...roomy, work: null }); rows = []; pass();
      if (!hold || rows.some(r => r.kind === 'hold-release')) return fail('a hold kept while the work disk cannot be read');
      disk = () => ({ ...roomy, work: { totalGb: 4000, freeGb: 3000 } }); rows = []; pass();
      if (hold || !rows.some(r => r.kind === 'hold-release')) return fail('no hold once both disks have room');
      disk = () => ({ totalGb: 4000, freeGb: 150, work: null }); doors = []; rows = []; pass();
      if (!hasWorktreeDoor()) return fail('a short home disk is cleaned although the work disk cannot be read');
      hold = undefined; state = { unreachable: {}, excluded: [] };
      paid = false; hq = true; disk = () => live.diskSpace('-'); doors = []; rows = []; pass();
      const hqList = rows.some(r => r.op === 'doors.run' && String(r.detail).includes('HQ shadow') && String(r.detail).includes('--worktrees'));
      if (doors.length) return simWorldFailure(`E1 doors run for HQ with the switch off: expected 0, observed ${doors.length} (${JSON.stringify(doors)})`);
      if (!hqList) return simWorldFailure(`E1 doors.run details for HQ with the switch off: expected HQ shadow list with --worktrees, observed ${JSON.stringify(rows.filter(r => r.op === 'doors.run').map(r => r.detail))}`);
      if (doors.length || !rows.some(r => r.op === 'doors.run' && String(r.detail).includes('HQ shadow') && String(r.detail).includes('--worktrees'))) return fail('no doors and an HQ shadow row naming --worktrees');
      disk = () => ({ totalGb: 4000, freeGb: 20 }); healthCalls = 0; rows = []; pass();
      if (doors.length || healthCalls || hold || state.excluded.length || !rows.some(r => r.op === 'host.exclude' && r.detail === 'HQ shadow: would exclude')) return fail('no doors, health updates, hold or exclusion and an HQ shadow exclusion row');
      disk = () => live.diskSpace('-');
      runPlaybook(path, null, ports, { ...opts, duty: 'disk' });
      if (doors.length) return fail('no doors');
      const unknownPolicy = { ...ports, roomPolicy: () => null };
      runPlaybook(path, null, unknownPolicy, opts);
      if (doors.length) return fail('no doors');
      const enabled = { ...ports, roomPolicy: () => ({ ...live.roomPolicy()!, homeostasis_hq_apply: true }) };
      runPlaybook(path, null, enabled, { ...opts, duty: 'disk' });
      if (!hasWorktreeDoor()) return fail('one worktree door');
      disk = () => ({ totalGb: 4000, freeGb: 20 }); doors = []; healthCalls = 0;
      const enabledRun = runDutyPlaybook('guardian', 'disk-pressure', 'SIM', false, ctx.universeRoot, enabled).result;
      if (!enabledRun || enabledRun.failed.length || !hasWorktreeDoor() || healthCalls !== 1 || !hold || !state.excluded.includes('-')) return fail('a successful result, one worktree door, one health update and an exclusion hold');
      ctx.recorder.event('disk-home-policy', { result: 'act, server ok, unknown held, old hold released, HQ shadow' });
      return { ok: true };
    } finally { process.env.PATH = oldPath; process.env.HOME = oldHome; }
  },
}];
