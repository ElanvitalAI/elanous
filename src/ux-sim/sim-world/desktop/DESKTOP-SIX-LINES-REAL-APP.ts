// DESKTOP-SIX-LINES-REAL-APP (0.4.26 roster · CEO 2026-12-24) — proof scene. The rehearsal
// table has six measured lines for each system (build · sign · install · launch · update ·
// uninstall) on the real Mac and Windows apps. A missing line stops the release from being
// called ready, and a system without a machine is shown as «못 잼» rows that stay visible
// instead of collapsing to zero (ELAN-ORGANS: 못 잰 숫자는 0이 아니다).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SIX_LINES,
  SIX_LINE_SYSTEMS,
  graphSixLineReceipts,
  readSixLinesTable,
  renderSixLinesTable,
  sixLinesDirFor,
  sixLinesReadiness,
  versionAtLeast,
  writeSixLineReceipt,
  type SixLinesTable,
} from '../../../release-loop/rehearsal-six-lines.js';
import { releaseReadiness } from '../../../../scripts/release-loop/release-readiness.js';
import { runReleaseIfReady } from '../../../cli/release-run-if-ready.js';
import type { SimWorldScenario } from '../types.js';

const id = 'DESKTOP-SIX-LINES-REAL-APP';
const VERSION = '0.4.26';
const AT = '2026-12-24T12:00:00.000Z';

// `type` (not `interface`) so it satisfies Readonly<Record<string, unknown>> —
// interfaces lack the implicit index signature Record parameters require.
export type SixLinesProbe = {
  emptyMissing: number;
  emptyRendered: string[];
  emptyNoMachine: boolean;
  partialMissing: number;
  partialMacLines: string[];
  partialWindowsNoMachine: boolean;
  partialReady: boolean;
  fullMissing: number;
  fullReady: boolean;
  fullRendered: string[];
  staleBuildCause: string;
  graphMeasured: string[];
  gate: Record<string, boolean>;
}

export async function runSixLinesProbe(root = tmpdir()): Promise<SixLinesProbe> {
  const stateRoot = mkdtempSync(join(root, 'six-lines-'));
  try {
    const sixLinesDir = sixLinesDirFor(join(stateRoot, 'releases', VERSION));

    // Phase A — no machine connected anywhere: both systems stay visible as «못 잼 (no-machine)».
    const empty = readSixLinesTable(sixLinesDir, VERSION);
    const emptyReadiness = sixLinesReadiness(sixLinesDir, VERSION);

    // Phase B — the real Mac app rehearsed build and sign; the other four mac lines stay
    // honestly «못 잼 (unmeasured)» and Windows stays machine-less.
    writeSixLineReceipt(sixLinesDir, { version: VERSION, system: 'mac', line: 'build', at: AT, evidence: 'real-mac:dist/elanous.dmg built' });
    writeSixLineReceipt(sixLinesDir, { version: VERSION, system: 'mac', line: 'sign', at: AT, evidence: 'real-mac:codesign --verify ok' });
    const partial = readSixLinesTable(sixLinesDir, VERSION);
    const partialReadiness = sixLinesReadiness(sixLinesDir, VERSION);

    // Phase C — every real line measured on both apps: the table turns ready.
    for (const system of SIX_LINE_SYSTEMS) {
      for (const line of SIX_LINES) {
        if (system === 'mac' && (line === 'build' || line === 'sign')) continue;
        writeSixLineReceipt(sixLinesDir, { version: VERSION, system, line, at: AT, evidence: `real-${system}:${line} verified` });
      }
    }
    const full = readSixLinesTable(sixLinesDir, VERSION);
    const fullReadiness = sixLinesReadiness(sixLinesDir, VERSION);

    // A stale receipt from another release never counts as this table's measurement.
    writeSixLineReceipt(sixLinesDir, { version: '0.4.25', system: 'mac', line: 'build', at: AT, evidence: 'stale:0.4.25' });
    const stale = readSixLinesTable(sixLinesDir, VERSION);

    // Rehearsal-graph lines: only steps that ran to done with exit 0 earn a receipt
    // (desktop-win-sign failed here, so windows/sign earns nothing from the graph).
    const graphReceipts = graphSixLineReceipts({
      'desktop-build': { status: 'done', exit: 0 },
      'mac-sign-check': { status: 'done', exit: 0 },
      'desktop-win-sign': { status: 'done', exit: 2 },
      'rehearsal': { status: 'done', exit: 0 },
    }, VERSION, AT);

    const rowOf = (table: SixLinesTable, system: 'mac' | 'windows') => table.rows.find(row => row.system === system)!;
    const macBuildStale = rowOf(stale, 'mac').lines.find(cell => cell.line === 'build')!;

    return {
      emptyMissing: empty.missing.length,
      emptyRendered: renderSixLinesTable(empty),
      emptyNoMachine: empty.rows.every(row => row.machine === false
        && row.lines.every(cell => cell.measured === false && cell.cause === 'no-machine')),
      partialMissing: partial.missing.length,
      partialMacLines: rowOf(partial, 'mac').lines.filter(cell => cell.measured).map(cell => cell.line),
      partialWindowsNoMachine: rowOf(partial, 'windows').machine === false
        && rowOf(partial, 'windows').lines.every(cell => cell.measured === false && cell.cause === 'no-machine'),
      partialReady: partialReadiness.ready,
      fullMissing: full.missing.length,
      fullReady: fullReadiness.ready,
      fullRendered: renderSixLinesTable(full),
      staleBuildCause: macBuildStale.measured ? 'measured' : macBuildStale.cause,
      graphMeasured: graphReceipts.map(receipt => `${receipt.system}/${receipt.line}`),
      gate: {
        '0.4.25': versionAtLeast('0.4.25', '0.4.26'),
        '0.4.26': versionAtLeast('0.4.26', '0.4.26'),
        '0.4.27': versionAtLeast('0.4.27', '0.4.26'),
      },
    };
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

// Exercise the release entry against a separate ledger, without changing the original probe's inputs.
async function shippedPathChecks(root: string): Promise<string[]> {
  const ledgerRoot = mkdtempSync(join(root, 'six-lines-shipped-'));
  const dir = sixLinesDirFor(join(ledgerRoot, 'release', VERSION));
  const failures: string[] = [];
  const check = (name: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed))
      failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  const readiness = (_version = VERSION, options?: { isPidAlive?: (pid: number) => boolean }) => releaseReadiness(VERSION, {
    ledgerRoot, ...options, now: () => new Date(AT), checklist: () => ({ ok: true, red: [], undecided: [], blocked: [] }),
  });
  const receipt = (system: typeof SIX_LINE_SYSTEMS[number], line: typeof SIX_LINES[number]) =>
    writeSixLineReceipt(dir, { version: VERSION, system, line, at: AT, evidence: `real-${system}:${line} verified` });
  try {
    // Mac has a machine; Windows has no receipts and must remain visible in the actual blocked verdict.
    for (const line of SIX_LINES) receipt('mac', line);
    const emptyWindows = readiness();
    check('machine-less release reason', 'six-lines-blocked', emptyWindows.reason);
    if (!emptyWindows.ready && emptyWindows.reason === 'six-lines-blocked') {
      check('machine-less Windows rendered', `windows | ${Array(6).fill('못 잼 (no-machine)').join(' | ')}`,
        renderSixLinesTable(emptyWindows.details.table).find(row => row.startsWith('windows |')));
    }
    for (const line of SIX_LINES) receipt('windows', line);
    const full = sixLinesReadiness(dir, VERSION);
    check('full readiness table', ['system | build | sign | install | launch | update | uninstall',
      `mac | ${Array(6).fill('measured').join(' | ')}`,
      `windows | ${Array(6).fill('measured').join(' | ')}`], renderSixLinesTable(full.table));
    check('full release reason', 'ready', readiness().reason);

    // Each individual missing receipt, on either system, must stop the shipped entry.
    for (const system of SIX_LINE_SYSTEMS) for (const line of SIX_LINES) {
      rmSync(join(dir, `${system}-${line}.json`));
      const verdict = readiness();
      check(`${system}/${line} release reason`, 'six-lines-blocked', verdict.reason);
      if (!verdict.ready && verdict.reason === 'six-lines-blocked')
        check(`${system}/${line} missing`, [`${system}/${line}`], verdict.details.missing);
      let ran = false;
      const result = await runReleaseIfReady(VERSION, {
        ledgerRoot, readiness, run: async () => { ran = true; },
      });
      check(`${system}/${line} run entry`, { skipped: true, reason: 'six-lines-blocked', detail: `missing: ${system}/${line}` }, result);
      check(`${system}/${line} run invoked`, false, ran);
      receipt(system, line);
    }
    return failures;
  } finally {
    rmSync(ledgerRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The rehearsal table has six measured lines per system; a missing line blocks ready and a machine-less system is shown as «못 잼»',
  async run(ctx) {
    const out = await runSixLinesProbe(ctx.universeRoot);
    ctx.recorder.event('release.rehearsal.six-lines', out);
    const shippedFailures = await shippedPathChecks(ctx.universeRoot);
    ctx.recorder.event('release.rehearsal.six-lines.shipped', { failures: shippedFailures });
    const ok = shippedFailures.length === 0
      && out.emptyMissing === 12
      && out.emptyNoMachine
      && out.emptyRendered.length === 3
      && out.emptyRendered.slice(1).every(row => (row.match(/못 잼/g) ?? []).length === 6)
      && out.partialMissing === 10
      && out.partialMacLines.length === 2
      && out.partialWindowsNoMachine
      && out.partialReady === false
      && out.fullMissing === 0
      && out.fullReady === true
      && out.fullRendered.length === 3
      && out.fullRendered.slice(1).every(row => (row.match(/measured/g) ?? []).length === 6)
      && out.staleBuildCause === 'invalid-receipt'
      && JSON.stringify(out.graphMeasured) === JSON.stringify(['mac/build', 'mac/sign', 'windows/build'])
      && out.gate['0.4.25'] === false
      && out.gate['0.4.26'] === true
      && out.gate['0.4.27'] === true;
    return ok
      ? { ok: true }
      : { ok: false, reason: 'six-lines-table-broken', diff: JSON.stringify({ shippedFailures, out }) };
  },
}];
