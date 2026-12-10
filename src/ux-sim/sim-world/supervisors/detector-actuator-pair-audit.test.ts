import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { accountability, type Accountability, type DetectorRow } from '../../../kit/supervisor-index/owners.js';
import { auditPairs, observeBaseline, preserveOutside, repo } from './detector-actuator-pair-audit.js';

function row(partial: Partial<DetectorRow> & Pick<DetectorRow, 'graph'>): DetectorRow {
  return {
    file: `graphs/triggers/${partial.graph}.yaml`,
    owner: 'owner',
    ok: true,
    why: 'supervises',
    ...partial,
  };
}

function report(detectors: DetectorRow[]): Accountability {
  return {
    agents: [],
    top: [],
    detectors,
    kpis: [],
    unownedKpis: [],
    duplicateOwnerKpis: [],
    unownedDetectors: detectors.filter((item) => !item.ok).map((item) => item.graph),
  };
}

test('DETECTOR-ACTUATOR-PAIR-AUDIT reads every real detector and keeps an outside input', () => {
  const live = accountability(repo);
  const audit = auditPairs(live);
  expect(audit.source).toBe('accountability');
  expect(audit.fabricated).toBe(false);
  expect(audit.detectors).toBe(live.detectors.length);
  expect(audit.paired + live.unownedDetectors.length).toBe(live.detectors.length);
  expect(audit.gaps.every((gap) => live.detectors.some((item) => item.graph === gap.detector && !item.ok))).toBe(true);
  expect(preserveOutside({ keep: 'main' })).toEqual({ keep: 'main' });
  const baseline = observeBaseline();
  expect(baseline.detectors).toBe(live.detectors.length);
  expect(baseline.unowned).toBe(live.unownedDetectors.length);
});

test('DETECTOR-ACTUATOR-PAIR-AUDIT exposes hot-split, tick, stale-divert, and unowned gaps without inventing rows', () => {
  const audit = auditPairs(report([
    row({ graph: 'hot-split-measured', ok: false, owner: null, why: 'no owner' }),
    row({ graph: 'tick-watch', ok: false, owner: null, why: 'no watch' }),
    row({ graph: 'stale-divert', ok: false, owner: null, why: 'no repair' }),
    row({ graph: 'cell-118', ok: false, owner: null, why: 'unowned' }),
    row({ graph: 'already-paired', ok: true, why: 'supervises: already-paired' }),
  ]));
  expect(audit.gaps.map((gap) => gap.kind)).toEqual(['hot-split', 'tick', 'stale-divert', 'unowned']);
  expect(audit.hotSplitMeasured).toBe(0);
  expect(audit.tickWatched).toBe(0);
  expect(audit.staleDivertRepaired).toBe(0);
  expect(audit.paired).toBe(1);
  expect(audit.gaps.some((gap) => gap.detector === 'already-paired')).toBe(false);
});

test('DETECTOR-ACTUATOR-PAIR-AUDIT records origin/main through simCli and a temporary config dir', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'detector-pair-simcli-'));
  const baseline = observeBaseline();
  const satisfied = baseline.unowned === 0 && baseline.hotSplit > 0 && baseline.tick > 0 && baseline.staleDivert > 0;
  const result = await simCli(
    ['sim', 'run', 'supervisors/DETECTOR-ACTUATOR-PAIR-AUDIT', '--seeds', '1', '--engine', 'legacy', '--config-dir', configDir],
    { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 90_000, configRoot: configDir },
  );
  const text = `${result.stdout}\n${result.stderr}`;
  if (satisfied) {
    expect(result.exitCode, text).toBe(0);
    expect(result.stdout).toContain('GREEN supervisors:supervisors/DETECTOR-ACTUATOR-PAIR-AUDIT');
  } else {
    expect(result.exitCode, text).not.toBe(0);
    expect(text).toContain('XFAIL DETECTOR-ACTUATOR-PAIR-AUDIT');
    expect(text).toContain(`unowned=${baseline.unowned}`);
  }
}, 120_000);
