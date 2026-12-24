import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { legacyPullPolicy } from '../../../kit/work-pull/index.js';
import { addItem, listChecklist, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

const seat = 'HAND-01';
const version = '9.9.49';
const roles = { fallback: { kind: 'hand' as const, pool: true }, seats: [] };
const policy = { ...legacyPullPolicy(), ownership: { split: true, supervisorSeats: [], offPoolLanes: ['*-MAIL-*'], requires: { crown: ['[crown]'] } } };

function claim(root: string, id: string) {
  setElanousConfigDir(root);
  const snapshot = listChecklist(version).items as unknown as BoardCell[];
  const deps: WorkNextDeps = { now: Date.now, version, cells: () => snapshot, scopeOf: () => 'TC',
    isCoordinator: s => s === seat, isJudge: () => false, lastActiveMs: () => undefined,
    seatRoles: roles, policy: () => policy,
    swap: (cell, input) => {
      writeFileSync(join(root, id), 'ready');
      const until = Date.now() + 15_000;
      while (!existsSync(join(root, id === 'RACE-A' ? 'RACE-B' : 'RACE-A'))) {
        if (Date.now() > until) throw new Error('claim barrier timed out');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
      return swapOwnerIf(version, cell, input);
    },
    setWriter: (cell, input) => setWriterIf(version, cell, input),
  };
  return workNext(seat, deps, { handPull: true, targetCell: id }).code;
}

if (import.meta.main && process.argv[2] === '--claim') {
  console.log(JSON.stringify({ code: claim(process.argv[3]!, process.argv[4]!) }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52098',
  title: 'Hand with ladder coordinator authority keeps the hand claim fences',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'corefix-52098-'));
    const before = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      for (const id of ['RACE-A', 'RACE-B']) addItem(version, { id, title: id, doneCriterion: 'completed' });
      const snapshot = listChecklist(version).items as unknown as BoardCell[];
      const base: WorkNextDeps = { now: Date.now, version, cells: () => snapshot, scopeOf: () => 'TC',
        isCoordinator: s => s === seat, isJudge: () => false, lastActiveMs: () => undefined,
        seatRoles: roles, policy: () => policy, swap: (id, input) => swapOwnerIf(version, id, input),
        setWriter: (id, input) => setWriterIf(version, id, input) };
      const children = ['RACE-A', 'RACE-B'].map(id => Bun.spawn([process.execPath, import.meta.path, '--claim', root, id], {
        env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdout: 'pipe', stderr: 'pipe',
      }));
      const results = await Promise.all(children.map(async child => {
        const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        if (code !== 0) throw new Error(`claim child exit ${code}: ${stderr}`);
        return JSON.parse(stdout.trim()).code as number;
      }));
      const held = listChecklist(version).items.filter(c => c.owner === seat).length;
      const run = (id: string, title: string, extra: Partial<WorkNextDeps> = {}) => workNext(seat, {
        ...base, cells: () => [{ id, title, status: 'yellow', updatedAt: new Date(0).toISOString() }],
        swap: () => ({ outcome: 'swapped' }), setWriter: undefined, ...extra,
      }, { handPull: true });
      const disk = run('DISK', 'normal', { hostDisk: () => ({ host: 'test', freeMb: 1, minimumFreeMb: 100, held: false }) });
      const lane = run('OPS-MAIL-ONE', 'normal');
      const capability = run('CAP', '[crown] restricted');
      const ordinary = run('ORDINARY', 'normal');
      const skilled = run('SKILLED', '[crown] restricted', { skillsOf: () => ['crown'] });
      const checks = [
        ['race', { codes: [0, 4], held: 1 }, { codes: results.sort(), held }],
        ['disk', { code: 3, blocked: 'host-disk' }, { code: disk.code, blocked: 'blocked' in disk ? disk.blocked : undefined }],
        ['lane', 3, lane.code], ['requires', 3, capability.code], ['ordinary', 0, ordinary.code], ['skilled', 0, skilled.code],
      ] as const;
      const bad = checks.filter(([, expected, actual]) => JSON.stringify(expected) !== JSON.stringify(actual));
      if (bad.length) return { ok: false, diff: bad.map(([part, expected, actual]) => `${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`).join('\u2028') };
      ctx.recorder.event('corefix-52098', { checks });
      return { ok: true };
    } finally {
      if (before) setElanousConfigDir(before, source); else resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
