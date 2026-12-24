import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kitPorts, runDutyPlaybook } from '../../../kit/homeostasis/live.js';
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
      let disk = () => live.diskSpace('-'); let hq = false, paid = false;
      const ports = { ...live, hosts: () => [{ host: '-', hq, paid, health: hold ? 'reserved' : 'healthy', note: hold ?? null, holdNote: hold }],
        diskSpace: () => disk(), runDoor: (_h: string, a: readonly string[]) => { doors.push(a.join(' ')); return { ok: true, line: 'simulated' }; },
        setHealth: (_h: string, health: string) => { healthCalls++; hold = health === 'healthy' ? undefined : 'homeostasis:disk-pressure 99%'; return true; },
        readState: () => state, writeState: (s: KitState) => { state = s; }, row: (r: Record<string, unknown>) => rows.push(r), card: (key: string) => { cards.push(key); }, brief: () => {}, note: () => {} };
      const pass = () => {
        const result = runDutyPlaybook('guardian', 'disk-pressure', 'SIM', false, ctx.universeRoot, ports).result;
        if (!result || result.failed.length) throw new Error(`disk duty failed: ${JSON.stringify(result)}`);
      };
      const fail = (s: string) => simWorldFailure(s + ' ' + JSON.stringify({ state, hold, doors, rows }));
      pass();
      if (doors.length !== 2 || !rows.some(r => r.op === 'disk.measure' && r.outcome === 'pressure')) return fail('home volume should act');
      doors = []; rows = []; paid = true; disk = () => ({ totalGb: 160, freeGb: 70 }); pass();
      if (doors.length || !rows.some(r => r.op === 'disk.measure' && r.outcome === 'recovered')) return fail('server should not act');
      hold = 'homeostasis:disk-pressure 99%'; state = { unreachable: {}, excluded: ['-'], heldSince: { '-': new Date(Date.now() - 31 * 60_000).toISOString() } }; rows = []; disk = () => null; healthCalls = 0; pass();
      if (!hold || !state.excluded.includes('-') || doors.length || healthCalls) return fail('unmeasured must preserve hold');
      if (!cards.includes('host-held:-')) return fail('unmeasured hold must still trigger the 30-minute notice');
      disk = () => ({ totalGb: 160, freeGb: 70 }); rows = []; pass();
      if (hold || state.excluded.length || !rows.some(r => r.kind === 'hold-release')) return fail('old disk hold must release');
      paid = false; disk = () => ({ totalGb: 4000, freeGb: 20 }); doors = []; rows = []; pass();
      if (!hold || !rows.some(r => r.op === 'disk.after' && r.outcome === 'low')) return fail('below stop must hold');
      disk = () => ({ totalGb: 4000, freeGb: 210 }); doors = []; rows = []; pass();
      if (!hold || doors.length) return fail('between act and release must retain hold without doors');
      disk = () => ({ totalGb: 4000, freeGb: 221 }); pass();
      if (hold) return fail('above release must release hold');
      paid = true; hold = 'homeostasis:disk-pressure 99%'; disk = () => ({ totalGb: 100, freeGb: 28 }); rows = []; pass();
      if (!hold || rows.some(r => r.kind === 'hold-release')) return fail('a small disk under its stop line must stay held');
      disk = () => ({ totalGb: 100, freeGb: 34 }); pass();
      if (hold) return fail('a small disk above its stop line must release');
      paid = false; hq = true; disk = () => live.diskSpace('-'); doors = []; rows = []; pass();
      if (doors.length || !rows.some(r => r.op === 'doors.run' && String(r.detail).includes('HQ shadow') && String(r.detail).includes('--worktrees'))) return fail('HQ must only record both doors');
      disk = () => ({ totalGb: 4000, freeGb: 20 }); healthCalls = 0; rows = []; pass();
      if (doors.length || healthCalls || hold || state.excluded.length || !rows.some(r => r.op === 'host.exclude' && r.detail === 'HQ shadow: would exclude')) return fail('HQ below stop must record, not execute, exclusion');
      disk = () => live.diskSpace('-');
      runPlaybook(path, null, ports, { ...opts, duty: 'disk' });
      if (doors.length) return fail('HQ alias must not bypass shadow');
      const unknownPolicy = { ...ports, roomPolicy: () => null };
      runPlaybook(path, null, unknownPolicy, opts);
      if (doors.length) return fail('unknown policy must not run doors');
      const enabled = { ...ports, roomPolicy: () => ({ ...live.roomPolicy()!, homeostasis_hq_apply: true }) };
      runPlaybook(path, null, enabled, { ...opts, duty: 'disk' });
      if (doors.length !== 2) return fail('HQ switch should enable both doors');
      disk = () => ({ totalGb: 4000, freeGb: 20 }); doors = []; healthCalls = 0;
      const enabledRun = runDutyPlaybook('guardian', 'disk-pressure', 'SIM', false, ctx.universeRoot, enabled).result;
      if (!enabledRun || enabledRun.failed.length || doors.length !== 2 || healthCalls !== 1 || !hold || !state.excluded.includes('-')) return fail('HQ switch should enable exclusion');
      ctx.recorder.event('disk-home-policy', { result: 'act, server ok, unknown held, old hold released, HQ shadow' });
      return { ok: true };
    } finally { process.env.PATH = oldPath; process.env.HOME = oldHome; }
  },
}];
