import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { federation } from '../../../els/federation-client.js';
import { collectStalledPanes, readMaintenanceHosts } from '../../../els/pane-stall.js';
import { join } from 'node:path';
import { readDumpPolicy, runDump } from '../../../els/dump.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STATUS-BOARD-STALL-VISIBLE',
  title: 'Status board exposes all stalled hands and matches dump counts',
  async run(ctx) {
    const now = Date.parse('2026-12-03T18:02:00Z');
    const minute = 60_000;
    const host = 'sim-host-a';
    const panes = [
      { seat: 'HAND-CC-2', host, address: `${host}:w1/t1/p1`, workspace: 'HND', tab: 't1', pane: 'p1', activityState: 'blocked', lastEventAtMs: now - 14 * minute, status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: now - 14 * minute, source: 'reported' } },
      { seat: 'HAND-AGY', host, address: `${host}:w1/t2/p2`, workspace: 'HND', tab: 't2', pane: 'p2', activityState: 'idle', lastEventAtMs: now - 20 * minute, status: { state: 'WAITING_REPLY', reason: 'DEPENDENCY_WAIT', detail: 'JUD', since: now - 20 * minute, source: 'reported' } },
      { seat: 'HAND-MSB1', host, address: `${host}:w1/t3/p3`, workspace: 'HND', tab: 't3', pane: 'p3', activityState: 'idle', lastEventAtMs: now - 25 * minute },
      { seat: 'HAND-QUIET', host, address: `${host}:w1/t4/p4`, workspace: 'HND', tab: 't4', pane: 'p4', activityState: 'working', lastEventAtMs: now - 40 * minute, status: { state: 'STALLED', since: now - 40 * minute, source: 'derived' } },
    ];
    const screens: Record<string, string> = {
      [panes[0].address]: 'Bash command\n  echo hello\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n',
      [panes[1].address]: 'Waiting for JUD decision for 20 minutes\n',
      [panes[2].address]: `Waiting for ${host} maintenance pregate\n`,
      [panes[3].address]: 'Running task\n',
    };
    ctx.recorder.step('four synthetic stalled hands');
    ctx.recorder.event('stall.input', { now, panes, screens });
    const state = join(ctx.universeRoot, 'state');
    mkdirSync(join(state, 'els'), { recursive: true });
    const fd = openSync(state, 'r');
    const shortState = `/proc/self/fd/${fd}`;
    const envKeys = ['ELANOUS_STATE_DIR', 'ELANOUS_ELS_HOST', 'HERDR_ENV', 'ELANOUS_ELS_PANE_TOKEN', 'ELANOUS_ELS_OWNER_TOKEN', 'ELANOUS_ELS_RUNTIME_TOKEN_FILE'] as const;
    const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    const previousConfig = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const server = createServer(socket => {
      let pending = '';
      socket.on('data', chunk => {
        pending += chunk.toString();
        let end: number;
        while ((end = pending.indexOf('\n')) >= 0) {
          const request = JSON.parse(pending.slice(0, end)) as { op: string; pane?: string };
          pending = pending.slice(end + 1);
          const localPanes = panes.map(pane => ({ ...pane, address: pane.address.split(':')[1] }));
          const message = request.op === 'ls' ? JSON.stringify({ panes: localPanes, tabs: [], workspaces: [] })
            : request.op === 'read' ? (Object.entries(screens).find(([address]) => address.endsWith(`/${request.pane}`))?.[1] ?? '') : 'auth: ok';
          socket.write(`${JSON.stringify({ exitCode: 0, message })}\n`);
        }
      });
    });
    let board: Awaited<ReturnType<typeof collectStalledPanes>>;
    let result: Awaited<ReturnType<typeof runDump>>;
    try {
      for (const key of envKeys) delete process.env[key];
      process.env.ELANOUS_STATE_DIR = shortState;
      process.env.ELANOUS_ELS_HOST = host;
      setElanousConfigDir(shortState);
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(join(shortState, 'els', 'els.sock'), resolve); });
      const fed = federation();
      const listing = await fed.list();
      if (listing.exitCode !== 0) throw new Error(`fake federation list failed: ${listing.message}`);
      const listed = JSON.parse(listing.message) as { panes: typeof panes };
      if (listed.panes.length !== 4) throw new Error(`fake federation returned ${listed.panes.length} panes`);
      const res = join(ctx.universeRoot, 'RES');
      mkdirSync(res, { recursive: true });
      writeFileSync(join(res, `${host}-DRAIN`), '');
      const maintenanceHosts = readMaintenanceHosts(res);
      board = await collectStalledPanes(listed.panes, async address => {
        const frame = await fed.frame(address);
        return frame.ok ? { ok: true, text: frame.plain } : { ok: false, error: frame.error };
      }, { now, staleMin: readDumpPolicy().staleMin, maintenanceHosts });
      result = await runDump({
        list: () => fed.list(), frame: address => fed.frame(address), now: () => now, maintenanceHosts,
        mkdir: path => mkdirSync(path, { recursive: true }), write: (path, content) => writeFileSync(path, content),
      }, { root: join(ctx.universeRoot, 'dumps'), policy: readDumpPolicy() });
      ctx.recorder.event('stall.observed', { board, dump: result });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      closeSync(fd);
      if (previousConfig) setElanousConfigDir(previousConfig, previousSource); else resetElanousConfigDir();
      for (const key of envKeys) { const value = previousEnv[key]; if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
    const rows = board.lines;
    const expected = [
      ['HAND-CC-2', '⏸'], ['HAND-AGY', '⏳'],
      ['HAND-MSB1', '🔧'], ['HAND-QUIET', '💤'],
    ];
    const rowCheck = rows.length === 4 && expected.every(([seat, mark]) =>
      rows.filter(row => row.includes(seat!) && row.includes(mark!)).length === 1);
    const dumpCount = 'error' in result ? null : result.summary.stuck;
    const countCheck = board.counts.total === 4 && dumpCount === 4 && board.counts.total === dumpCount;
    ctx.recorder.event('stall.checks', { rowCheck, countCheck, rows, boardCount: board.counts.total, dumpCount });
    if (!rowCheck || !countCheck) {
      const diff = `expected four distinct stall rows and board/dump counts of 4; got ${JSON.stringify({ rows, counts: board.counts, dumpCount })}`;
      return { ok: false, diff, reason: 'status board rows or stalled counts do not match the four synthetic hands' };
    }
    return { ok: true };
  },
}];
