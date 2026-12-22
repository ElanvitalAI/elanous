import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import type { browserTokenKpi } from '../../../cli/browser-kpi.js';
import { DESKTOP_BROWSER_RUNTIMES } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

async function invoke(json = true) {
  const lines: string[] = [];
  // Empty safety ledger: this proof measures the start-token group of the single `browser kpi`.
  const safetyRoot = mkdtempSync(join(tmpdir(), 'browser-kpi-proof-'));
  const program = new Command().exitOverride();
  registerBrowserAnnotateCommand(program, {
    out: { log: line => lines.push(line) },
    exit: code => { throw new Error(`CLI exit ${code}`); },
    connect: async () => { throw new Error('KPI must not connect to a browser'); },
    safetyRoot: () => safetyRoot,
  });
  try { await program.parseAsync(['browser', 'kpi', ...(json ? ['--json'] : [])], { from: 'user' }); }
  finally { rmSync(safetyRoot, { recursive: true, force: true }); }
  assert.equal(lines.length, 1);
  return json ? JSON.stringify(JSON.parse(lines[0]!).startTokens) : lines[0]!;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-START-TOKEN-KPI-PROOF',
  title: 'Browser CLI reports bundle token estimates and tracks a synthetic schema expansion',
  async run() {
    const report = JSON.parse(await invoke()) as ReturnType<typeof browserTokenKpi>;
    assert.equal(report.measurement, 'estimated');
    assert.equal(report.baseline.name, 'Playwright MCP');
    assert.equal(report.baseline.startTokens, 3940);
    assert.deepEqual(report.bundles.map(row => row.bundle), ['browser', 'browser-contract', 'desktop-browser', 'companion-browser']);
    assert.deepEqual(report.bundles[0], {
      bundle: 'browser', exposure: 'grouped-startup', toolCount: 1, startTokens: 93, baselineRatio: 93 / 3940,
    });
    for (const row of report.bundles) {
      assert.ok(Number.isInteger(row.startTokens) && row.startTokens > 0);
      assert.equal(row.baselineRatio, row.startTokens / 3940);
    }
    // Inject a schema change through the real catalog; fixed/precomputed KPI rows must fail.
    const spec = DESKTOP_BROWSER_RUNTIMES[0]!.spec;
    const previous = spec.description;
    try {
      spec.description += 'x'.repeat(400);
      const changed = JSON.parse(await invoke()) as typeof report;
      assert.equal(changed.bundles[2]!.startTokens, report.bundles[2]!.startTokens + 100);
      assert.equal(changed.bundles[2]!.baselineRatio, (report.bundles[2]!.startTokens + 100) / 3940);
      assert.deepEqual(changed.bundles[0], report.bundles[0]);
    } finally { spec.description = previous; }
    const table = await invoke(false);
    for (const row of report.bundles) assert.ok(table.includes(`${row.bundle}\t${row.exposure}\t${row.toolCount}\t${row.startTokens}`));
    assert.ok(table.includes('estimated'));
    assert.ok(table.includes('historical reported reference'));
    // proc-lifecycle (setsid/double-fork/sync-busy/reaper/windows/inherited-fd): n/a;
    // this command only serializes schemas, without browser connections or subprocesses.
    return { ok: true };
  },
}];
