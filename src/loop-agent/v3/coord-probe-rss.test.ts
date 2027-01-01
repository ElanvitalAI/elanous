import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../ux-sim/in-process-cli.js';

// Source: board cell COORD-PROBE-RSS-100. Bun reports peak child RSS in bytes.
const peakRssBudgetBytes = 100_000_000;
// Source: #42822 measured up to 6.62 s for a full cold probe with drills.
const childTimeoutMs = 15_000;

const verbs = ['dump', 'probe'] as const;

test('loop dump and probe produce their reports with measured peak RSS', async () => {
  const peaks: Record<string, number> = {};
  for (const verb of verbs) {
    const root = mkdtempSync(join(tmpdir(), 'coord-probe-rss-'));
    try {
      const result = await simCli(['loop', verb, ...(verb === 'probe' ? ['--fresh'] : []), '--state-root', root, '--json'], {
        mode: 'spawn', allowPaths: [['loop', verb]], stateRoot: root, injectTestFlag: false,
        env: { HOME: root, XDG_CONFIG_HOME: undefined, NODE_ENV: undefined },
        measurePeakRss: true, timeoutMs: childTimeoutMs,
      });
      expect(result.exitCode, result.stderr).toBe(0);
      const output = JSON.parse(result.stdout);
      if (verb === 'dump') {
        expect(output.loops.length).toBeGreaterThan(0); // Source: #42822 reports results for the shipped agent catalog.
        expect(output.hostErrors).toEqual([]);
        expect(existsSync(join(output.dir, 'index.json'))).toBe(true);
      } else {
        expect(output.federation.graded).toBeGreaterThan(0); // Source: #42822 reports 17 graded coordinators.
        expect(existsSync(output.page)).toBe(true);
      }
      peaks[verb] = result.peakRssBytes ?? 0;
      expect(peaks[verb]).toBeGreaterThan(0); // Source: #42822 measures a positive peak RSS for both commands.
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // The board target is soft. Run this check on a quiet measurement host for acceptance.
  if (process.env.ELANOUS_CHECK_COORD_PROBE_RSS === '1') {
    console.info('Loop command peak RSS in bytes', peaks);
    expect(Math.max(...Object.values(peaks)), JSON.stringify(peaks)).toBeLessThanOrEqual(peakRssBudgetBytes);
  }
}, 35_000); // Source: two child runs with a 15 s timeout each, plus cleanup.
