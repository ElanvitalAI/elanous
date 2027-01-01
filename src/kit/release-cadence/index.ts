// kit/release-cadence — YAML-RELEASE-CADENCE-DEF (0.4.3 P1 · 내부 문서 `YAML-SYSTEM` §3 #12).
// Single fail-closed reader for graphs/policies/release-cadence.yaml:
//   - cut / rehearsal / hard rehearsal (T-4h) / GO / auto-surgery / publish clocks
//   - waiver & criticality rules (critical priorities, dispositions, security-4 non-waivable)
//   - checklist ledger boundary (cells stay data in `eln release checklist`)
//   - OPS-RULES prose cadence detector & pointer replacer (zero duplicated prose times)
//
// 세 얼굴:
//   관측 = parsed cadence snapshot + resolved clock (rehearsalAt · hardRehearsalAt · cutAt · autoSurgeryAt · goAt · publishAt)
//   판단 근거 = graphs/policies/release-cadence.yaml (strict schema + ordering invariants)
//   수복과 인계 = missing/malformed/unordered YAML throws loudly (fail-closed · zero silent defaults)
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface ReleaseCadencePrimary {
  readonly publishLocal: string;
  readonly publishHour: number;
  readonly publishMinute: number;
  readonly cutBeforePublishMin: number;
  readonly rehearsalBeforePublishMin: number;
  readonly hardRehearsalBeforePublishMin: number;
  readonly goBeforePublishMin: number;
  readonly autoSurgeryBeforePublishMin: number;
  readonly demoCheckBeforeDemoMin: number;
}

export interface ReleaseCadenceHardRehearsal {
  readonly beforePublishMin: number;
  readonly realPathOnly: boolean;
  readonly requiredStages: readonly string[];
  readonly maxWaitMin: number;
  readonly expectMin: number;
}

export interface ReleaseCadenceWaiver {
  readonly windowBeforePublishMin: number;
  readonly autoSurgeryBeforePublishMin: number;
  readonly criticalPriorities: readonly string[];
  readonly criticalDispositions: readonly string[];
  readonly noncriticalWaiveRequiresReason: boolean;
  readonly security4Waivable: boolean;
  readonly proposerMayWriteDisposition: boolean;
}

export interface ReleaseCadencePolicy {
  readonly version: 1;
  readonly timezone: string;
  readonly utcOffsetMin: number;
  readonly slotsKst: readonly string[];
  readonly primary: ReleaseCadencePrimary;
  readonly hardRehearsal: ReleaseCadenceHardRehearsal;
  readonly waiver: ReleaseCadenceWaiver;
  readonly checklistLedger: {
    readonly storage: 'data';
    readonly command: string;
  };
  readonly opsRulesProse: {
    readonly replaced: boolean;
    readonly ownerYaml: string;
  };
}

export interface ReleaseCadenceClock {
  readonly rehearsalAt: string;
  readonly hardRehearsalAt: string;
  readonly cutAt: string;
  readonly autoSurgeryAt: string;
  readonly goAt: string;
  readonly publishAt: string;
  readonly demoAt?: string;
}

export interface CadenceWaiverInput {
  readonly priority?: string | null;
  readonly must?: boolean;
  readonly disposition?: string | null;
  readonly security4?: boolean;
  readonly reason?: string | null;
}

export interface CadenceWaiverDecision {
  readonly critical: boolean;
  readonly waivable: boolean;
  readonly why: string;
}

export interface OpsRulesProseMatch {
  readonly line: number;
  readonly text: string;
  readonly pattern: string;
}

const hhmmPattern = /^([01]\d|2[0-3]):([0-5]\d)$/;
const msPerMinute = 60_000; // 출처: 내부 문서 `YAML-SYSTEM` §3 #12 (time unit conversion)
const msPerDay = 86_400_000; // 출처: 내부 문서 `YAML-SYSTEM` §3 #12 (calendar day in ms)
const minUtcOffsetMin = -720; // 출처: 내부 문서 `YAML-SYSTEM` §3 #12 (IANA UTC-12 minimum offset)
const maxUtcOffsetMin = 840; // 출처: 내부 문서 `YAML-SYSTEM` §3 #12 (IANA UTC+14 maximum offset)
const minutesPerHour = 60; // 출처: 내부 문서 `YAML-SYSTEM` §3 #12 (time unit conversion)

function parseHhmm(value: unknown, key: string): { text: string; hour: number; minute: number } {
  if (typeof value !== 'string') throw new Error(`release-cadence policy: ${key} must be HH:MM`);
  const match = hhmmPattern.exec(value.trim());
  if (!match) throw new Error(`release-cadence policy: ${key} must be HH:MM (got ${value})`);
  return { text: `${match[1]}:${match[2]}`, hour: Number(match[1]), minute: Number(match[2]) };
}

function parsePosInt(value: unknown, key: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`release-cadence policy: ${key} must be a positive integer`);
  }
  return value;
}

function parseBool(value: unknown, key: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`release-cadence policy: ${key} must be a boolean`);
  return value;
}

function parseNonEmptyStrings(value: unknown, key: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`release-cadence policy: ${key} must be a non-empty string list`);
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new Error(`release-cadence policy: ${key} contains an invalid entry`);
    }
    out.push(item.trim());
  }
  return out;
}

/** Resolve graphs/policies/release-cadence.yaml (or ELANOUS_RELEASE_CADENCE_POLICY override for isolated universes). */
export function releaseCadencePolicyPath(root = resolve(import.meta.dir, '../../..')): string {
  const override = process.env.ELANOUS_RELEASE_CADENCE_POLICY?.trim();
  if (override) return resolve(override);
  return join(root, 'graphs', 'policies', 'release-cadence.yaml');
}

/** Fail-closed parser for graphs/policies/release-cadence.yaml. Throws on any missing, unknown, or misordered value. */
export function parseReleaseCadencePolicy(text: string): ReleaseCadencePolicy {
  const raw = parse(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('release-cadence policy: YAML document must be a mapping');
  if (raw.version !== 1) throw new Error('release-cadence policy: version must be 1');

  const timezone = typeof raw.timezone === 'string' && raw.timezone.trim() ? raw.timezone.trim() : '';
  if (!timezone) throw new Error('release-cadence policy: timezone is required');
  const utcOffsetMin = raw.utc_offset_minutes;
  if (
    typeof utcOffsetMin !== 'number'
    || !Number.isInteger(utcOffsetMin)
    || utcOffsetMin < minUtcOffsetMin
    || utcOffsetMin > maxUtcOffsetMin
  ) {
    throw new Error('release-cadence policy: utc_offset_minutes must be an integer between -720 and 840');
  }

  if (!Array.isArray(raw.slots_kst) || raw.slots_kst.length === 0) {
    throw new Error('release-cadence policy: slots_kst must be a non-empty HH:MM list');
  }
  const slotsKst: string[] = [];
  const seenSlots = new Set<string>();
  for (const slot of raw.slots_kst) {
    const parsed = parseHhmm(slot, 'slots_kst[]');
    if (seenSlots.has(parsed.text)) throw new Error(`release-cadence policy: duplicate slot ${parsed.text}`);
    seenSlots.add(parsed.text);
    slotsKst.push(parsed.text);
  }

  const p = raw.primary as Record<string, unknown> | undefined;
  if (!p || typeof p !== 'object') throw new Error('release-cadence policy: primary block missing');
  const publish = parseHhmm(p.publish_local, 'primary.publish_local');
  if (!seenSlots.has(publish.text)) {
    throw new Error(`release-cadence policy: primary.publish_local (${publish.text}) must appear in slots_kst`);
  }
  const cutBeforePublishMin = parsePosInt(p.cut_before_publish_minutes, 'primary.cut_before_publish_minutes');
  const rehearsalBeforePublishMin = parsePosInt(p.rehearsal_before_publish_minutes, 'primary.rehearsal_before_publish_minutes');
  const hardRehearsalBeforePublishMin = parsePosInt(
    p.hard_rehearsal_before_publish_minutes,
    'primary.hard_rehearsal_before_publish_minutes',
  );
  const goBeforePublishMin = parsePosInt(p.go_before_publish_minutes, 'primary.go_before_publish_minutes');
  const autoSurgeryBeforePublishMin = parsePosInt(
    p.auto_surgery_before_publish_minutes,
    'primary.auto_surgery_before_publish_minutes',
  );
  const demoCheckBeforeDemoMin = parsePosInt(
    p.demo_check_before_demo_minutes,
    'primary.demo_check_before_demo_minutes',
  );

  const hr = raw.hard_rehearsal as Record<string, unknown> | undefined;
  if (!hr || typeof hr !== 'object') throw new Error('release-cadence policy: hard_rehearsal block missing');
  const hrBeforePublishMin = parsePosInt(hr.before_publish_minutes, 'hard_rehearsal.before_publish_minutes');
  const realPathOnly = parseBool(hr.real_path_only, 'hard_rehearsal.real_path_only');
  const requiredStages = parseNonEmptyStrings(hr.required_stages, 'hard_rehearsal.required_stages');
  const maxWaitMin = parsePosInt(hr.max_wait_minutes, 'hard_rehearsal.max_wait_minutes');
  const expectMin = parsePosInt(hr.expect_minutes, 'hard_rehearsal.expect_minutes');
  if (hrBeforePublishMin !== hardRehearsalBeforePublishMin) {
    throw new Error(
      `release-cadence policy: hard_rehearsal.before_publish_minutes (${hrBeforePublishMin}) must match primary.hard_rehearsal_before_publish_minutes (${hardRehearsalBeforePublishMin})`,
    );
  }

  // Strict cadence ordering: rehearsal <= hard_rehearsal < cut < auto_surgery <= cut & go < cut < publish.
  if (!(rehearsalBeforePublishMin >= hardRehearsalBeforePublishMin && hardRehearsalBeforePublishMin > cutBeforePublishMin)) {
    throw new Error(
      'release-cadence policy: ordering violation — expected rehearsal >= hard_rehearsal > cut before publish',
    );
  }
  if (!(cutBeforePublishMin > autoSurgeryBeforePublishMin && autoSurgeryBeforePublishMin > goBeforePublishMin)) {
    throw new Error(
      'release-cadence policy: ordering violation — expected cut > auto_surgery > go before publish',
    );
  }

  const w = raw.waiver as Record<string, unknown> | undefined;
  if (!w || typeof w !== 'object') throw new Error('release-cadence policy: waiver block missing');
  const windowBeforePublishMin = parsePosInt(w.window_before_publish_minutes, 'waiver.window_before_publish_minutes');
  const waiverAutoSurgeryMin = parsePosInt(
    w.auto_surgery_before_publish_minutes,
    'waiver.auto_surgery_before_publish_minutes',
  );
  if (waiverAutoSurgeryMin !== autoSurgeryBeforePublishMin) {
    throw new Error(
      `release-cadence policy: waiver.auto_surgery_before_publish_minutes (${waiverAutoSurgeryMin}) must match primary.auto_surgery_before_publish_minutes (${autoSurgeryBeforePublishMin})`,
    );
  }
  const criticalPriorities = parseNonEmptyStrings(w.critical_priorities, 'waiver.critical_priorities');
  const criticalDispositions = parseNonEmptyStrings(w.critical_dispositions, 'waiver.critical_dispositions');
  const noncriticalWaiveRequiresReason = parseBool(
    w.noncritical_waive_requires_reason,
    'waiver.noncritical_waive_requires_reason',
  );
  const security4Waivable = parseBool(w.security4_waivable, 'waiver.security4_waivable');
  if (security4Waivable) {
    throw new Error('release-cadence policy: waiver.security4_waivable must be false (security-4 is never waivable)');
  }
  const proposerMayWriteDisposition = parseBool(
    w.proposer_may_write_disposition,
    'waiver.proposer_may_write_disposition',
  );

  const cl = raw.checklist_ledger as Record<string, unknown> | undefined;
  if (!cl || typeof cl !== 'object' || cl.storage !== 'data') {
    throw new Error('release-cadence policy: checklist_ledger.storage must be "data"');
  }
  if (typeof cl.command !== 'string' || !cl.command.trim()) {
    throw new Error('release-cadence policy: checklist_ledger.command is required');
  }

  const ops = raw.ops_rules_prose as Record<string, unknown> | undefined;
  if (!ops || typeof ops !== 'object') throw new Error('release-cadence policy: ops_rules_prose block missing');
  const replaced = parseBool(ops.replaced, 'ops_rules_prose.replaced');
  const ownerYaml = typeof ops.owner_yaml === 'string' && ops.owner_yaml.trim() ? ops.owner_yaml.trim() : '';
  if (!ownerYaml) throw new Error('release-cadence policy: ops_rules_prose.owner_yaml is required');

  return {
    version: 1,
    timezone,
    utcOffsetMin,
    slotsKst,
    primary: {
      publishLocal: publish.text,
      publishHour: publish.hour,
      publishMinute: publish.minute,
      cutBeforePublishMin,
      rehearsalBeforePublishMin,
      hardRehearsalBeforePublishMin,
      goBeforePublishMin,
      autoSurgeryBeforePublishMin,
      demoCheckBeforeDemoMin,
    },
    hardRehearsal: {
      beforePublishMin: hrBeforePublishMin,
      realPathOnly,
      requiredStages,
      maxWaitMin,
      expectMin,
    },
    waiver: {
      windowBeforePublishMin,
      autoSurgeryBeforePublishMin: waiverAutoSurgeryMin,
      criticalPriorities,
      criticalDispositions,
      noncriticalWaiveRequiresReason,
      security4Waivable,
      proposerMayWriteDisposition,
    },
    checklistLedger: {
      storage: 'data',
      command: cl.command.trim(),
    },
    opsRulesProse: {
      replaced,
      ownerYaml,
    },
  };
}

const cadencePolicyCache = new Map<string, { mtimeMs: number; size: number; value: ReleaseCadencePolicy }>();

/** Load and validate graphs/policies/release-cadence.yaml. Throws loudly on missing or malformed files. */
export function loadReleaseCadencePolicy(path = releaseCadencePolicyPath()): ReleaseCadencePolicy {
  if (!existsSync(path)) throw new Error(`release-cadence policy missing: ${path}`);
  const st = statSync(path);
  const cached = cadencePolicyCache.get(path);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.value;
  const value = parseReleaseCadencePolicy(readFileSync(path, 'utf8'));
  cadencePolicyCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value });
  return value;
}

/**
 * Derive a complete ReleaseCadenceClock from an explicit publishAt ISO timestamp using offsets from the cadence YAML.
 * Any explicitly provided rehearsalAt/cutAt overrides are preserved and checked for strict ordering.
 */
export function deriveClockFromPublishAt(
  policy: ReleaseCadencePolicy,
  publishAt: string,
  overrides: { rehearsalAt?: string | null; hardRehearsalAt?: string | null; cutAt?: string | null; demoAt?: string } = {},
): ReleaseCadenceClock {
  const pubMs = Date.parse(publishAt);
  if (!Number.isFinite(pubMs)) throw new Error(`release-cadence: publishAt must be an ISO time: ${publishAt}`);

  const cutMs = overrides.cutAt ? Date.parse(overrides.cutAt) : pubMs - policy.primary.cutBeforePublishMin * msPerMinute;
  const rehMs = overrides.rehearsalAt
    ? Date.parse(overrides.rehearsalAt)
    : pubMs - policy.primary.rehearsalBeforePublishMin * msPerMinute;
  const hardRehMs = overrides.hardRehearsalAt
    ? Date.parse(overrides.hardRehearsalAt)
    : pubMs - policy.hardRehearsal.beforePublishMin * msPerMinute;
  const autoSurgeryMs = pubMs - policy.waiver.autoSurgeryBeforePublishMin * msPerMinute;
  const goMs = pubMs - policy.primary.goBeforePublishMin * msPerMinute;

  if (![cutMs, rehMs, hardRehMs].every(Number.isFinite)) {
    throw new Error('release-cadence: override clock field is not a valid ISO time');
  }
  if (!(rehMs < cutMs && cutMs < pubMs)) {
    throw new Error('release-cadence: expected rehearsalAt < cutAt < publishAt');
  }
  if (overrides.demoAt !== undefined && !Number.isFinite(Date.parse(overrides.demoAt))) {
    throw new Error(`release-cadence: demoAt must be an ISO time: ${overrides.demoAt}`);
  }

  return {
    rehearsalAt: new Date(rehMs).toISOString(),
    hardRehearsalAt: new Date(hardRehMs).toISOString(),
    cutAt: new Date(cutMs).toISOString(),
    autoSurgeryAt: new Date(autoSurgeryMs).toISOString(),
    goAt: new Date(goMs).toISOString(),
    publishAt: new Date(pubMs).toISOString(),
    ...(overrides.demoAt ? { demoAt: new Date(Date.parse(overrides.demoAt)).toISOString() } : {}),
  };
}

/**
 * Derive the next release cadence clock around `now` directly from the YAML policy.
 * - Default mode uses the policy's configured UTC offset (e.g. Asia/Seoul UTC+9).
 * - `useLocalTz: true` aligns the publish wall-clock hour/minute to the host's local timezone (for release-rocket local tests).
 */
export function deriveCadenceClock(
  policy: ReleaseCadencePolicy,
  now: Date,
  opts: { graceMin?: number; slotLocal?: string; useLocalTz?: boolean } = {},
): ReleaseCadenceClock {
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) throw new Error('release-cadence: now must be a valid Date');
  const graceMs = (opts.graceMin ?? 0) * msPerMinute;
  const slot = opts.slotLocal ? parseHhmm(opts.slotLocal, 'slotLocal') : {
    text: policy.primary.publishLocal,
    hour: policy.primary.publishHour,
    minute: policy.primary.publishMinute,
  };
  if (opts.slotLocal && !policy.slotsKst.includes(slot.text)) {
    throw new Error(`release-cadence: slot ${slot.text} is not listed in slots_kst`);
  }

  let publishMs: number;
  if (opts.useLocalTz) {
    const pub = new Date(nowMs);
    pub.setHours(slot.hour, slot.minute, 0, 0);
    if (nowMs >= pub.getTime() + graceMs) pub.setDate(pub.getDate() + 1);
    publishMs = pub.getTime();
  } else {
    const offsetMs = policy.utcOffsetMin * msPerMinute;
    const localMidnightUtcMs = Math.floor((nowMs + offsetMs) / msPerDay) * msPerDay - offsetMs;
    const slotOfDayMs = (slot.hour * minutesPerHour + slot.minute) * msPerMinute;
    publishMs = localMidnightUtcMs + slotOfDayMs;
    if (nowMs >= publishMs + graceMs) publishMs += msPerDay;
  }

  return deriveClockFromPublishAt(policy, new Date(publishMs).toISOString());
}

/** Verify whether a hard rehearsal execution mode satisfies `hard_rehearsal.real_path_only`. */
export function validateHardRehearsalMode(
  policy: ReleaseCadencePolicy,
  opts: { dryRun: boolean },
): { ok: true } | { ok: false; reason: string } {
  if (policy.hardRehearsal.realPathOnly && opts.dryRun) {
    return {
      ok: false,
      reason: 'hard rehearsal requires the real release run path (dry-run substitution is prohibited by release-cadence.yaml)',
    };
  }
  return { ok: true };
}

/** Evaluate checklist cell criticality & waiver eligibility purely from the cadence YAML waiver rules. */
export function evaluateCadenceWaiver(policy: ReleaseCadencePolicy, input: CadenceWaiverInput): CadenceWaiverDecision {
  if (input.security4) {
    return { critical: true, waivable: false, why: 'security-4' };
  }
  const priority = input.priority?.trim() ?? '';
  const disposition = input.disposition?.trim() ?? '';
  if (priority && policy.waiver.criticalPriorities.includes(priority)) {
    return { critical: true, waivable: false, why: priority };
  }
  if (input.must) {
    return { critical: true, waivable: false, why: 'MUST' };
  }
  if (disposition && policy.waiver.criticalDispositions.includes(disposition)) {
    return { critical: true, waivable: false, why: disposition };
  }
  if (policy.waiver.noncriticalWaiveRequiresReason && !(input.reason && input.reason.trim())) {
    return { critical: false, waivable: false, why: 'waiver-reason-required' };
  }
  return { critical: false, waivable: true, why: priority || '-' };
}

/** Whether `now` is inside the pre-publish waiver proposal window `[publishAt - window, publishAt)`. */
export function isInWaiverWindow(policy: ReleaseCadencePolicy, publishAt: string, now: Date): boolean {
  const pubMs = Date.parse(publishAt);
  const nowMs = now.getTime();
  if (!Number.isFinite(pubMs) || !Number.isFinite(nowMs)) return false;
  return nowMs >= pubMs - policy.waiver.windowBeforePublishMin * msPerMinute && nowMs < pubMs;
}

/** Whether a normal run blocked by a non-critical refusal should auto-switch to quick-surgery at `now`. */
export function isAutoSurgeryDue(policy: ReleaseCadencePolicy, publishAt: string, now: Date): boolean {
  const pubMs = Date.parse(publishAt);
  const nowMs = now.getTime();
  if (!Number.isFinite(pubMs) || !Number.isFinite(nowMs)) return false;
  return nowMs >= pubMs - policy.waiver.autoSurgeryBeforePublishMin * msPerMinute;
}

/** Release-cadence milestones a prose clock list names right after an `HH:MM` (optionally `T-1h`). */
const cadenceClockMilestones: ReadonlyArray<{ key: string; re: RegExp }> = [
  { key: 'traffic', re: /트래픽\s*컨트롤/u },
  { key: 'hard-rehearsal', re: /(?:하드\s*)?예행/u },
  { key: 'landing-deadline', re: /착지\s*마감/u },
  { key: 'cut', re: /컷/u },
  { key: 'publish', re: /발행/u },
];
const clockThenLabel = /(?:^|[^\d:-])~?(\d{1,2}):(\d{2})\s*(?:T\s*[-−]\s*\d+\s*h\s*)?([^\s\d·,.;:()]+(?:\s+[^\s\d·,.;:()]+)?)/gu;
/** A decision/history stamp (`11-12 07:58`) near the head of a line — such lines are ledger history, never cadence prose. */
const decisionStampHead = /^.{0,24}?\b\d{1,2}-\d{2}\s+\d{1,2}:(?:\d{2}|\dx)\b/u;
/** Minimum distinct milestones (`HH:MM <milestone>`) for a line to read as a duplicated cadence clock list. */
const minCadenceClockMilestones = 3;

/** Distinct release-cadence milestones that a line lists as `HH:MM <milestone>` (structure, not literal times). */
export function cadenceClockMilestonesInLine(line: string): string[] {
  if (decisionStampHead.test(line)) return [];
  const seen = new Set<string>();
  for (const m of line.matchAll(clockThenLabel)) {
    const label = m[3] ?? '';
    const hit = cadenceClockMilestones.find(ms => label.search(ms.re) === 0);
    if (hit) seen.add(hit.key);
  }
  return cadenceClockMilestones.map(ms => ms.key).filter(k => seen.has(k));
}

function isCadenceClockList(line: string): boolean {
  return cadenceClockMilestonesInLine(line).length >= minCadenceClockMilestones;
}

const opsRulesProseCadenceRules: ReadonlyArray<{ id: string; test: (line: string) => boolean }> = [
  { id: 'hard-rehearsal-t-minus-4h', test: line => /발행\s*\d+\s*시간\s*전\s*[«"]하드\s*예행[»"]/u.test(line) },
  { id: 'cut-two-hours-before', test: line => /컷\s*=\s*발행\s*\d+\s*시간\s*전\s*\(\d{1,2}:\d{2}\s*판/u.test(line) },
  { id: 'rehearsal-before-cut-prose', test: line => /예행\(하드\s*예행·critpath\s*dry-run\)은\s*컷보다\s*먼저.*\d{1,2}:\d{2}/u.test(line) },
  { id: 'daily-default-clock-list', test: line => /기본\s*시각/u.test(line) && isCadenceClockList(line) },
  { id: 'publish-night-clock-list', test: line => /발행\s*밤/u.test(line) && isCadenceClockList(line) },
  { id: 'cadence-clock-list', test: line => isCadenceClockList(line) },
];

/** Detect duplicated prose release cadence clock lines in OPS-RULES markdown. */
export function detectOpsRulesProseCadence(markdown: string): OpsRulesProseMatch[] {
  const matches: OpsRulesProseMatch[] = [];
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const hit = opsRulesProseCadenceRules.find(rule => rule.test(line));
    if (hit) matches.push({ line: i + 1, text: line, pattern: hit.id });
  }
  return matches;
}

/** Replace prose release cadence lines in OPS-RULES markdown with a single pointer to graphs/policies/release-cadence.yaml. */
export function replaceOpsRulesProseCadence(
  markdown: string,
  ownerYaml = 'graphs/policies/release-cadence.yaml',
): { text: string; replacedLines: number[] } {
  const replacedLines: number[] = [];
  const out = markdown.split(/\r?\n/).map((line, idx) => {
    const hit = opsRulesProseCadenceRules.find(rule => rule.test(line));
    if (!hit) return line;
    replacedLines.push(idx + 1);
    return `- 로직(${hit.id}): \`${ownerYaml}\` (발행 주기 정본 · 산문 시각 삭제)`;
  });
  return { text: out.join('\n'), replacedLines };
}
