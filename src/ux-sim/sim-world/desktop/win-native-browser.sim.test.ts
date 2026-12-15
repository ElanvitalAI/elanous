import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BROWSER_BRIDGE_PROBE_CLEANUP_ROW,
  BROWSER_BRIDGE_PROBE_ROWS,
  runBrowserBridgeProbe,
} from '../../../../scripts/win/browser-bridge-probe.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-native-browser.js';

test('WIN-NATIVE-BROWSER scenes pass with real loopback bridge and win32 seam', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'win-native-browser-sim-'));
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  try {
    for (const scenario of simWorldScenarios) {
      const res = await scenario.run({
        world: 'desktop',
        scenarioId: scenario.id,
        engine: 'legacy',
        seed: 1,
        universeRoot,
        random: () => 0,
        device: () => { throw new Error('no device'); },
        recorder,
      });
      expect(res).toEqual({ ok: true });
    }
    expect(events).toEqual(['win-native-browser.roundtrip', 'win-native-browser.edges']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('runBrowserBridgeProbe records FAIL cleanup (threw: EBUSY) and SUMMARY when rm throws during cleanup', async () => {
  const workRoot = mkdtempSync(join(tmpdir(), 'win-native-browser-cleanup-'));
  try {
    const report = await runBrowserBridgeProbe({
      tempBaseDir: workRoot,
      rm: () => {
        throw Object.assign(
          new Error('EBUSY: resource busy or locked, rmdir C:\\Users\\홍길동\\secret-path'),
          { code: 'EBUSY' },
        );
      },
    });
    const expectedTotal = BROWSER_BRIDGE_PROBE_ROWS.length + 1;
    expect(report.failed).toBe(1);
    expect(report.passed).toBe(BROWSER_BRIDGE_PROBE_ROWS.length);
    expect(report.lines).toContain(`FAIL ${BROWSER_BRIDGE_PROBE_CLEANUP_ROW} (threw: EBUSY)`);
    expect(report.lines.at(-1)).toBe(`SUMMARY PASS ${BROWSER_BRIDGE_PROBE_ROWS.length}/${expectedTotal} FAIL 1`);
    expect(report.lines.join('\n')).not.toContain('resource busy');
    expect(report.lines.join('\n')).not.toContain('secret-path');
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
});
