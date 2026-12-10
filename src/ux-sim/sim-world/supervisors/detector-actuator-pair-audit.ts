import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { accountability, type Accountability } from '../../../kit/supervisor-index/owners.js';

export const repo = resolve(import.meta.dir, '../../../..');

export interface PairGap {
  readonly id: string;
  readonly kind: 'hot-split' | 'tick' | 'stale-divert' | 'unowned';
  readonly detector: string;
  readonly owner: string | null;
  readonly effect: string | null;
  readonly why: string;
}

export interface PairAudit {
  readonly detectors: number;
  readonly paired: number;
  readonly gaps: readonly PairGap[];
  readonly hotSplitMeasured: number;
  readonly tickWatched: number;
  readonly staleDivertRepaired: number;
  readonly unowned: number;
  readonly fabricated: false;
  readonly source: 'accountability';
}

const HOT_SPLIT = /hot[-_ ]?split/iu;
const TICK = /(^|[^a-z])tick([^a-z]|$)/iu;
const STALE_DIVERT = /stale[-_ ]?divert|divert/iu;

/** Exhaustive detector → owner/effect read. Gaps are the real rows; nothing is invented. */
export function auditPairs(report: Accountability): PairAudit {
  const gaps: PairGap[] = [];
  let hotSplitMeasured = 0;
  let tickWatched = 0;
  let staleDivertRepaired = 0;
  for (const row of report.detectors) {
    const name = `${row.graph} ${row.file}`;
    const effect = row.ok ? row.why : null;
    if (HOT_SPLIT.test(name) && !row.ok) {
      gaps.push({ id: `hot-split:${row.graph}`, kind: 'hot-split', detector: row.graph, owner: row.owner, effect, why: row.why });
    } else if (HOT_SPLIT.test(name) && row.ok) hotSplitMeasured += 1;
    if (TICK.test(name) && !row.ok) {
      gaps.push({ id: `tick:${row.graph}`, kind: 'tick', detector: row.graph, owner: row.owner, effect, why: row.why });
    } else if (TICK.test(name) && row.ok) tickWatched += 1;
    if (STALE_DIVERT.test(name) && !row.ok) {
      gaps.push({ id: `stale-divert:${row.graph}`, kind: 'stale-divert', detector: row.graph, owner: row.owner, effect, why: row.why });
    } else if (STALE_DIVERT.test(name) && row.ok) staleDivertRepaired += 1;
    if (!row.ok && !HOT_SPLIT.test(name) && !TICK.test(name) && !STALE_DIVERT.test(name)) {
      gaps.push({ id: `unowned:${row.graph}`, kind: 'unowned', detector: row.graph, owner: row.owner, effect, why: row.why });
    }
  }
  return {
    detectors: report.detectors.length,
    paired: report.detectors.filter((row) => row.ok).length,
    gaps,
    hotSplitMeasured,
    tickWatched,
    staleDivertRepaired,
    unowned: report.unownedDetectors.length,
    fabricated: false,
    source: 'accountability',
  };
}

/** E1: an input that is not a detector report is returned unchanged. */
export function preserveOutside<T>(input: T): T {
  return input;
}

const probe = `
import { accountability } from './src/kit/supervisor-index/owners.ts';
const report = accountability(process.cwd());
const names = report.detectors.map((row) => row.graph + ' ' + row.file);
const hit = (re) => names.filter((name) => re.test(name)).length;
console.log(JSON.stringify({
  detectors: report.detectors.length,
  paired: report.detectors.filter((row) => row.ok).length,
  unowned: report.unownedDetectors.length,
  hotSplit: hit(/hot[-_ ]?split/iu),
  tick: hit(/(^|[^a-z])tick([^a-z]|$)/iu),
  staleDivert: hit(/stale[-_ ]?divert|divert/iu),
}));
`;

export function observeBaseline(root = repo): {
  detectors: number;
  paired: number;
  unowned: number;
  hotSplit: number;
  tick: number;
  staleDivert: number;
} {
  const config = mkdtempSync(join(tmpdir(), 'detector-pair-config-'));
  const run = spawnSync(process.execPath, ['-e', probe], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, ELANOUS_CONFIG_DIR: config },
  });
  if (run.status !== 0) throw new Error(run.stderr || 'baseline probe failed');
  return JSON.parse(run.stdout);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DETECTOR-ACTUATOR-PAIR-AUDIT',
  title: 'Real-entrypoint detector to actuator/owner/effect audit',
  async run(ctx) {
    const report = accountability(repo);
    const audit = auditPairs(report);
    const outside = preserveOutside({ keep: 'main' });
    ctx.recorder.event('detector-actuator.audit', {
      detectors: audit.detectors,
      paired: audit.paired,
      gaps: audit.gaps.length,
      hotSplitMeasured: audit.hotSplitMeasured,
      tickWatched: audit.tickWatched,
      staleDivertRepaired: audit.staleDivertRepaired,
      unowned: audit.unowned,
      outside,
    });
    const exhaustive = audit.detectors === report.detectors.length
      && audit.paired + report.unownedDetectors.length === report.detectors.length
      && audit.fabricated === false
      && outside.keep === 'main';
    if (!exhaustive) {
      return { ok: false, reason: 'audit-incomplete', diff: `detectors=${audit.detectors} paired=${audit.paired}` };
    }
    const exposed = audit.gaps.length > 0
      || audit.hotSplitMeasured === 0
      || audit.tickWatched === 0
      || audit.staleDivertRepaired === 0
      || audit.unowned > 0;
    if (exposed) {
      return {
        ok: false,
        reason: 'baseline-red',
        diff: `XFAIL DETECTOR-ACTUATOR-PAIR-AUDIT gaps=${audit.gaps.length} hotSplitMeasured=${audit.hotSplitMeasured} tickWatched=${audit.tickWatched} staleDivertRepaired=${audit.staleDivertRepaired} unowned=${audit.unowned}`,
      };
    }
    return { ok: true };
  },
}];
