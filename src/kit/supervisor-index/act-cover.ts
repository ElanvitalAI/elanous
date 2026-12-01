// INDEX-RETIRE-NEEDS-ACT-COVER (0.4.7 P1 · OP):
// 1. Action-edge coverage guard: never emit `retire` for a cluster member unless `keep` covers all of its action edges.
// 2. Recurring one-shot launchd detector: flags StartCalendarInterval with Day and without Month (re-fires monthly).
// 3. Daily loop-agent layer 3-check verdict: KPI->action wiring, >=2 distinct actions, and memory usage.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RetireBlockedCandidate {
  readonly unit: string;
  readonly uncoveredActs: readonly string[];
  readonly reason: string;
}

export interface OneShotLaunchdWarning {
  readonly id: string;
  readonly day: number | null;
  readonly why: string;
}

export interface LoopAgentLayerCheck {
  readonly unit: string;
  readonly pass: boolean;
  readonly kpiToAction: boolean;
  readonly minTwoActions: boolean;
  readonly usesMemory: boolean;
  readonly failures: readonly string[];
}

/** Check whether `keep` covers every action edge of `candidate`. Uncovered actions block `retire`. */
export function checkRetireActCoverage(input: {
  readonly keep: string;
  readonly candidate: string;
  readonly keepOntoActs: ReadonlySet<string>;
  readonly candidateOntoActs: ReadonlySet<string>;
  readonly keepRawActs: ReadonlySet<string>;
  readonly candidateRawActs: ReadonlySet<string>;
  readonly forcedAbsorbOrShim?: boolean;
}): { readonly covered: boolean; readonly uncoveredActs: readonly string[]; readonly reason: string | null } {
  if (input.forcedAbsorbOrShim) {
    return { covered: true, uncoveredActs: [], reason: null };
  }
  const uncoveredOnto = [...input.candidateOntoActs].filter((a) => !input.keepOntoActs.has(a));
  if (uncoveredOnto.length > 0) {
    uncoveredOnto.sort();
    return {
      covered: false,
      uncoveredActs: uncoveredOnto,
      reason: `keep '${input.keep}' misses action edge(s): ${uncoveredOnto.join(', ')}`,
    };
  }
  if (input.candidateOntoActs.size === 0 && input.candidateRawActs.size > 0) {
    const uncoveredRaw = [...input.candidateRawActs].filter((a) => !input.keepRawActs.has(a));
    if (uncoveredRaw.length > 0) {
      uncoveredRaw.sort();
      return {
        covered: false,
        uncoveredActs: uncoveredRaw,
        reason: `keep '${input.keep}' misses raw action(s): ${uncoveredRaw.join(', ')}`,
      };
    }
  }
  return { covered: true, uncoveredActs: [], reason: null };
}

/**
 * Detect a "one-shot" launchd plist that sets StartCalendarInterval with Day but omits Month.
 * macOS launchd re-fires such plists every month on that Day instead of running once.
 */
export function detectMonthlyOneShotLaunchd(id: string, plistOrSpec: string): OneShotLaunchdWarning | null {
  const hasCalendar = /StartCalendarInterval/u.test(plistOrSpec);
  if (!hasCalendar) return null;

  // XML form: <key>StartCalendarInterval</key> ... <dict> ... <key>Day</key><integer>N</integer> ... </dict>
  const xmlDictMatch = plistOrSpec.match(/<key>StartCalendarInterval<\/key>\s*(?:<array>)?\s*<dict>([\s\S]*?)<\/dict>/iu);
  if (xmlDictMatch) {
    const block = xmlDictMatch[1] ?? '';
    const hasDay = /<key>Day<\/key>\s*<integer>(\d+)<\/integer>/iu.exec(block);
    const hasMonth = /<key>Month<\/key>/iu.test(block);
    if (hasDay && !hasMonth) {
      const day = Number(hasDay[1]);
      return {
        id,
        day: Number.isFinite(day) ? day : null,
        why: `StartCalendarInterval sets Day=${day} without Month — launchd re-fires monthly as a recurring one-shot`,
      };
    }
    return null;
  }

  // Flattened trigger spec form (from attachSchedules tag-stripped spec): "StartCalendarInterval ... Day 15 ..."
  const tail = plistOrSpec.slice(plistOrSpec.indexOf('StartCalendarInterval'));
  const flatDay = /\bDay\s+(\d{1,2})\b/u.exec(tail);
  const flatMonth = /\bMonth\b/u.test(tail);
  if (flatDay && !flatMonth) {
    const day = Number(flatDay[1]);
    return {
      id,
      day: Number.isFinite(day) ? day : null,
      why: `StartCalendarInterval sets Day=${day} without Month — launchd re-fires monthly as a recurring one-shot`,
    };
  }
  return null;
}

/** Scan a directory of launchd `.plist` files for recurring Day-without-Month one-shot jobs. */
export function scanLaunchdDirForMonthlyOneShots(launchdDir: string): OneShotLaunchdWarning[] {
  if (!launchdDir || !existsSync(launchdDir)) return [];
  const out: OneShotLaunchdWarning[] = [];
  for (const file of readdirSync(launchdDir).filter((f) => f.endsWith('.plist'))) {
    try {
      const xml = readFileSync(join(launchdDir, file), 'utf8');
      const warn = detectMonthlyOneShotLaunchd(`launchd:${file.replace(/\.plist$/u, '')}`, xml);
      if (warn) out.push(warn);
    } catch {
      /* ignore unreadable plist */
    }
  }
  return out;
}

/** Evaluate the daily 3-check loop-agent layer contract: KPI->action, >=2 actions, and memory usage. */
export function evaluateLoopAgentLayerCheck(input: {
  readonly unit: string;
  readonly kpis: ReadonlySet<string>;
  readonly rawActions: ReadonlySet<string>;
  readonly ontoActions: ReadonlySet<string>;
  readonly policyKeys: ReadonlySet<string>;
  readonly docText: string;
}): LoopAgentLayerCheck {
  const actionCount = Math.max(input.rawActions.size, input.ontoActions.size);
  const kpiToAction = input.kpis.size >= 1 && actionCount >= 1; // 출처: 내부 문서 `LOOP-AGENT-REDUNDANCY` (KPI->행동)
  const minTwoActions = input.rawActions.size >= 2; // 출처: 내부 문서 `LOOP-AGENT-REDUNDANCY` (행동 >= 2)
  const usesMemory =
    [...input.policyKeys].some((k) => /lesson|knowhow|memory|reflect|retro/iu.test(k))
    || /\b(?:lesson_cap|knowhow_cap|learn-knowhow|memory|기억|교훈)\b/iu.test(input.docText);

  const failures: string[] = [];
  if (!kpiToAction) failures.push('missing KPI->action wiring');
  if (!minTwoActions) failures.push(`fewer than 2 distinct actions (${input.rawActions.size})`);
  if (!usesMemory) failures.push('no memory/lesson usage declared');

  return {
    unit: input.unit,
    pass: failures.length === 0,
    kpiToAction,
    minTwoActions,
    usesMemory,
    failures,
  };
}
