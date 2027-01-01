import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDeviceLane } from '../../../cli/browser-device-lane.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { reviewFleet } from '../../../kit/review-loop/fleet.js';
import { butlerHome } from '../../../judge-butler/memory.js';
import { simWorldScenarios as browserDeviceLane } from './GOAL-BROWSER-REAL-DEVICE-LANE-NEXT-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export { browserDeviceLane };

const LINE = 'REVIEW fleet unavailable for review';
const DEVICE_LINE = 'REVIEW fleet unavailable for device-BROWSER';

type DailyMatrixRow = {
  readonly failureCell: { readonly id: string; readonly status: string } | null;
};

/** Collect open failure-cell topics from the landed browser-device lane daily report. */
async function openBrowserDeviceTopics(universeRoot: string): Promise<string[]> {
  const home = mkdtempSync(join(universeRoot, 'device-lane-'));
  const previous = getElanousConfigDirOverride();
  setElanousConfigDir(home);
  try {
    const ledger = join(home, 'attempts.jsonl');
    writeFileSync(ledger, '');
    const program = new Command().exitOverride();
    let output = '', status = 0;
    registerDeviceLane(program.command('browser'), s => { output = s; }, n => { status = n; });
    await program.parseAsync(['browser', 'device-lane', 'daily', ledger, '--day', '2026-01-03'], { from: 'user' });
    const report = JSON.parse(output) as { ok: boolean; matrix?: DailyMatrixRow[] };
    if (status !== 1 || report.ok !== false || !Array.isArray(report.matrix)) return [];
    return report.matrix
      .map(row => row.failureCell)
      .filter((cell): cell is { id: string; status: string } => cell !== null && cell.status === 'open')
      .map(cell => cell.id);
  } finally {
    previous === undefined ? resetElanousConfigDir() : setElanousConfigDir(previous);
    rmSync(home, { recursive: true, force: true });
  }
}

/** Judge sign is on, and open device topics from the browser-device lane are still waiting. */
function tick(root: string, atMs: number, deviceTopics: readonly string[]) {
  mkdirSync(butlerHome(root), { recursive: true });
  // Judge wait must be past judge_wait_target_min or device topics are not read.
  const at = new Date(atMs).toISOString();
  const since = new Date(atMs - 30 * 60_000).toISOString();
  writeFileSync(join(butlerHome(root), 'last-tick.json'), JSON.stringify({
    at,
    level: 'live',
    queue: deviceTopics.map(cell => ({ cell, since, lane: 'butler' })),
    deviceTopics,
    fleetGoals: [],
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-40DF513603014A32EEE9-2089-PROOF',
  title: 'Device waits do not create outages; an open review shortage is recorded once',
  async run(ctx) {
    const laneOutcome = await browserDeviceLane[0]!.run(ctx);
    if (!laneOutcome.ok) return laneOutcome;
    const deviceTopics = await openBrowserDeviceTopics(ctx.universeRoot);
    if (!deviceTopics.length) return simWorldFailure('no device topics', 'Browser-device lane opened no failure cells');

    const root = join(ctx.universeRoot, 'recovery');
    const t0 = Date.parse('2026-12-22T12:00:00Z');
    tick(root, t0, deviceTopics);
    const waiting = reviewFleet(root, t0, null, 0, () => ({ review: [], judge: [] }));
    if (!waiting) return simWorldFailure('no wait act', 'Judge sign did not ask the review fleet');
    await waiting.act();
    if (failures(root).some(f => f.line === DEVICE_LINE || f.line === LINE))
      return simWorldFailure('wait opened incident', 'Device evidence alone created a fleet incident');
    // source: #60957
    const waits = [{ since: new Date(t0 - 120 * 60_000).toISOString() }];
    const first = reviewFleet(root, t0, waits, 0, () => ({ review: [], judge: [] }));
    if (!first) return simWorldFailure('no fleet act', 'Judge sign did not ask the review fleet');
    await first.act();
    const opened = failures(root).filter(f => f.line === LINE);
    tick(root, t0 + 60_000, deviceTopics);
    const second = reviewFleet(root, t0 + 60_000, waits, 0, () => ({ review: [], judge: [] }));
    if (!second) return simWorldFailure('no second act', 'The next tick dropped the same device topic');
    await second.act();
    const again = failures(root).filter(f => f.line === LINE);
    const persisted = JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')) as { deviceTopics?: string[] };
    ctx.recorder.event('device-browser-once', {
      topics: deviceTopics,
      opened: opened.map(f => f.count),
      again: again.map(f => f.count),
    });
    if (opened.length !== 1 || opened[0]!.count !== 1 || again.length !== 1 || again[0]!.count !== 1 ||
      failures(root).some(f => f.line === DEVICE_LINE) || JSON.stringify(persisted.deviceTopics) !== JSON.stringify(deviceTopics))
      return simWorldFailure(JSON.stringify({ opened, again, deviceTopics: persisted.deviceTopics }), 'Review shortage was not stable, device outage was invented, or deviceTopics were lost');
    return { ok: true };
  },
}];
