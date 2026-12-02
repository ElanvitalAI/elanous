// kit/release-cadence — YAML-RELEASE-CADENCE-DEF (0.4.3 P1 · 내부 문서 `YAML-SYSTEM` §3 #12).
// Literal expectations (independent of product constants) · V1/V2/V3 verification · real release-graph & CLI wiring.
import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { registerReleaseGraphCommands } from '../../cli/release-graph-cli.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import { defaultClock } from '../../loop-agent/bodies/release-rocket.js';
import { loadCard } from '../../loop-agent/card.js';
import {
  createRun, earliestStart, loadRun, releaseSteps, tickRelease, type ExecDeps,
} from '../../release-loop/release-graph-exec.js';
import type { ConditionProbes } from '../../loops/trigger-conditions.js';
import {
  deriveCadenceClock, deriveClockFromPublishAt, detectOpsRulesProseCadence, evaluateCadenceWaiver,
  isAutoSurgeryDue, isInWaiverWindow, loadReleaseCadencePolicy, parseReleaseCadencePolicy,
  releaseCadencePolicyPath, replaceOpsRulesProseCadence, validateHardRehearsalMode,
} from './index.js';

const tempDirs: string[] = [];
const prevEnv = process.env.ELANOUS_RELEASE_CADENCE_POLICY;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  if (prevEnv === undefined) delete process.env.ELANOUS_RELEASE_CADENCE_POLICY;
  else process.env.ELANOUS_RELEASE_CADENCE_POLICY = prevEnv;
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function shippedRawDoc(): Record<string, unknown> {
  return parseYaml(readFileSync(releaseCadencePolicyPath(), 'utf8')) as Record<string, unknown>;
}

describe('graphs/policies/release-cadence.yaml', () => {
  test('loads shipped cadence policy with 06:00 KST publish, T-2h cut, T-4h hard rehearsal, T-8h rehearsal, T-60m auto-surgery, and data checklist ledger', () => {
    const policy = loadReleaseCadencePolicy();
    expect(policy.version).toBe(1); // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
    expect(policy.timezone).toBe('Asia/Seoul');
    expect(policy.utcOffsetMin).toBe(540); // 출처: 내부 문서 `YAML-SYSTEM` §3 #12 (Asia/Seoul UTC+9)
    expect(policy.slotsKst).toEqual(['06:00', '18:00']);
    expect(policy.primary).toEqual({
      publishLocal: '06:00',
      publishHour: 6, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      publishMinute: 0, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      cutBeforePublishMin: 120, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      rehearsalBeforePublishMin: 480, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      hardRehearsalBeforePublishMin: 240, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      goBeforePublishMin: 30, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      autoSurgeryBeforePublishMin: 60, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      demoCheckBeforeDemoMin: 60, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
    });
    expect(policy.hardRehearsal).toEqual({
      beforePublishMin: 240, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12 (T-4h hard rehearsal)
      realPathOnly: true,
      requiredStages: ['prebuild', 'registry', 'mirror-push', 'gate-pod', 'state-dir'],
      maxWaitMin: 180, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      expectMin: 90, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
    });
    expect(policy.waiver).toEqual({
      windowBeforePublishMin: 120, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      autoSurgeryBeforePublishMin: 60, // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      criticalPriorities: ['P0'],
      criticalDispositions: ['block'],
      noncriticalWaiveRequiresReason: true,
      security4Waivable: false,
      proposerMayWriteDisposition: false,
    });
    expect(policy.checklistLedger).toEqual({ storage: 'data', command: 'eln release checklist' });
    expect(policy.opsRulesProse).toEqual({ replaced: true, ownerYaml: 'graphs/policies/release-cadence.yaml' });
  });

  test('derives exact KST cadence clocks (06:00 publish -> 04:00 cut, 02:00 hard rehearsal T-4h, prev 22:00 rehearsal)', () => {
    const policy = loadReleaseCadencePolicy();
    // 2026-12-01 12:00 KST = 2026-12-01T03:00:00Z -> next 06:00 KST is 2026-12-02 06:00 KST (2026-12-01T21:00:00Z).
    const clock = deriveCadenceClock(policy, new Date('2026-12-01T03:00:00.000Z'));
    expect(clock).toEqual({
      rehearsalAt: '2026-12-01T13:00:00.000Z',
      hardRehearsalAt: '2026-12-01T17:00:00.000Z',
      cutAt: '2026-12-01T19:00:00.000Z',
      autoSurgeryAt: '2026-12-01T20:00:00.000Z',
      goAt: '2026-12-01T20:30:00.000Z',
      publishAt: '2026-12-01T21:00:00.000Z',
    });

    // Secondary 18:00 KST slot on 2026-12-01: 18:00 KST = 09:00Z -> cut 07:00Z, hard rehearsal T-4h = 05:00Z.
    const evening = deriveCadenceClock(policy, new Date('2026-12-01T03:00:00.000Z'), { slotLocal: '18:00' });
    expect(evening.publishAt).toBe('2026-12-01T09:00:00.000Z');
    expect(evening.cutAt).toBe('2026-12-01T07:00:00.000Z');
    expect(evening.hardRehearsalAt).toBe('2026-12-01T05:00:00.000Z');
    expect(evening.rehearsalAt).toBe('2026-12-01T01:00:00.000Z');
  });

  test('V1: editing cadence YAML shifts release-graph hard rehearsal, go, auto-surgery, and release-rocket defaultClock without code edits', async () => {
    const dir = makeTempDir('cadence-v1-');
    const custom = shippedRawDoc();
    custom.slots_kst = ['08:00', '18:00'];
    custom.primary = {
      ...(custom.primary as Record<string, unknown>),
      publish_local: '08:00',
      cut_before_publish_minutes: 150, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
      rehearsal_before_publish_minutes: 600, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
      hard_rehearsal_before_publish_minutes: 300, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
      go_before_publish_minutes: 45, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
      auto_surgery_before_publish_minutes: 90, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
    };
    custom.hard_rehearsal = {
      ...(custom.hard_rehearsal as Record<string, unknown>),
      before_publish_minutes: 300, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
    };
    custom.waiver = {
      ...(custom.waiver as Record<string, unknown>),
      auto_surgery_before_publish_minutes: 90, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
    };
    const customPath = join(dir, 'release-cadence.yaml');
    writeFileSync(customPath, stringifyYaml(custom));

    const policyA = loadReleaseCadencePolicy();
    const policyB = loadReleaseCadencePolicy(customPath);

    const publishAt = '2026-12-01T21:00:00.000Z';
    const clockA = deriveClockFromPublishAt(policyA, publishAt);
    const clockB = deriveClockFromPublishAt(policyB, publishAt);

    const stepsA = releaseSteps('0.4.3', clockA, { notesFile: '/h/n.md', prepDir: '/h/p' }, { cadence: policyA });
    const stepsB = releaseSteps('0.4.3', clockB, { notesFile: '/h/n.md', prepDir: '/h/p' }, { cadence: policyB });

    const hardRehA = stepsA.find(s => s.id === 'rehearsal-hard')!;
    const hardRehB = stepsB.find(s => s.id === 'rehearsal-hard')!;
    expect(earliestStart(hardRehA, clockA)).toBe(Date.parse('2026-12-01T17:00:00.000Z'));
    expect(earliestStart(hardRehB, clockB)).toBe(Date.parse('2026-12-01T16:00:00.000Z'));

    const goA = stepsA.find(s => s.id === 'go')!;
    const goB = stepsB.find(s => s.id === 'go')!;
    expect(earliestStart(goA, clockA)).toBe(Date.parse('2026-12-01T20:30:00.000Z'));
    expect(earliestStart(goB, clockB)).toBe(Date.parse('2026-12-01T20:15:00.000Z'));

    // Auto-surgery triggers at T-90m under policyB, not yet under policyA (T-60m).
    const atTMinus75m = new Date('2026-12-01T19:45:00.000Z');
    expect(isAutoSurgeryDue(policyA, publishAt, atTMinus75m)).toBe(false);
    expect(isAutoSurgeryDue(policyB, publishAt, atTMinus75m)).toBe(true);

    // release-rocket defaultClock reads the env-overridden YAML policy directly.
    process.env.ELANOUS_RELEASE_CADENCE_POLICY = customPath;
    await withPolicies(loadCard('release-rocket').policies, async () => {
      const d = defaultClock(new Date(2026, 11, 1, 12, 0));
      expect(new Date(d.publishAt).getHours()).toBe(8); // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
      expect(new Date(d.cutAt).getHours()).toBe(5); // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
      expect(new Date(d.cutAt).getMinutes()).toBe(30); // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
    });
  });

  test('release graph CLI plan/run --from-cadence and --cadence derive clocks from YAML and execute auto-surgery from YAML', async () => {
    const dir = makeTempDir('cadence-cli-');
    const lines: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      const program = new Command().exitOverride();
      registerReleaseGraphCommands(program.command('release'), {
        stateRoot: dir,
        exec: () => ({
          now: () => new Date('2026-12-01T03:00:00.000Z'),
          mode: () => 'shadow',
          detect: async () => null,
          post: () => 'msg#0',
          start: () => { throw new Error('must not start in shadow'); },
        }),
      });
      await program.parseAsync(['node', 'elanous', 'release', 'graph', 'plan', '0.4.3', '--from-cadence', '--full', '--json']);
      const planned = JSON.parse(lines.pop()!) as { clock: Record<string, string>; steps: Array<{ id: string }> };
      expect(planned.clock).toEqual({
        rehearsalAt: '2026-12-01T13:00:00.000Z',
        hardRehearsalAt: '2026-12-01T17:00:00.000Z',
        cutAt: '2026-12-01T19:00:00.000Z',
        publishAt: '2026-12-01T21:00:00.000Z',
      });
      expect(planned.steps.some(s => s.id === 'rehearsal-hard')).toBe(true);

      await program.parseAsync(['node', 'elanous', 'release', 'graph', 'run', '0.4.3', '--from-cadence', '--at', '2026-12-01T19:00:00.000Z', '--json']);
      const ran = JSON.parse(lines.pop()!) as { ok: boolean; mode: string; version: string };
      expect(ran.ok).toBe(true);
      expect(ran.mode).toBe('shadow');
      const saved = loadRun(dir, '0.4.3')!;
      expect(saved.clock.hardRehearsalAt).toBe('2026-12-01T17:00:00.000Z');
      expect(saved.clock.cutAt).toBe('2026-12-01T19:00:00.000Z');
      expect(saved.clock.publishAt).toBe('2026-12-01T21:00:00.000Z');
    } finally {
      process.stdout.write = origWrite;
      process.exitCode = 0;
    }

    // Verify tickRelease respects custom cadence auto_surgery_before_publish_minutes at T-75m.
    const stateRoot = makeTempDir('cadence-tick-');
    const custom = shippedRawDoc();
    custom.primary = { ...(custom.primary as Record<string, unknown>), auto_surgery_before_publish_minutes: 90 }; // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
    custom.waiver = { ...(custom.waiver as Record<string, unknown>), auto_surgery_before_publish_minutes: 90 }; // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
    const policy = parseReleaseCadencePolicy(stringifyYaml(custom));
    const clock = deriveClockFromPublishAt(policy, '2026-12-01T21:00:00.000Z');
    let now = new Date('2026-12-01T19:45:00.000Z');
    createRun(stateRoot, { version: '0.4.3', quick: true, clock, profile: 'normal', notesFile: '/h/n.md', prepDir: '/h/p' }, now);
    const state = loadRun(stateRoot, '0.4.3')!;
    state.hardStop = { at: now.toISOString(), by: 'graph', reason: 'soft check failed', step: 'pregate', noncritical: true };
    writeFileSync(join(stateRoot, 'release-graph', '0.4.3', 'state.json'), JSON.stringify(state));

    const probes: ConditionProbes = {
      now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => ({ ok: true }), readLines: () => [],
      cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
      publishedVersions: async () => [], installedVersion: async () => null,
    };
    const deps: ExecDeps = {
      now: () => now, stateRoot, mode: () => 'shadow', probes, detect: async () => null,
      start: () => 0, alive: () => false, post: () => 'msg#1',
      planOptions: { seatState: stateRoot, repo: stateRoot, instanceRoot: stateRoot, cli: 'elanous', cadence: policy },
    };
    const summary = await tickRelease('0.4.3', deps);
    expect(summary.events.some(e => e.kind === 'auto-quick-surgery')).toBe(true);
    expect(loadRun(stateRoot, '0.4.3')!.profile).toBe('quick-surgery');
  });

  test('hard rehearsal policy refuses dry-run substitution and waiver policy blocks P0/MUST/block/security-4', () => {
    const policy = loadReleaseCadencePolicy();
    expect(validateHardRehearsalMode(policy, { dryRun: true }).ok).toBe(false);
    expect(validateHardRehearsalMode(policy, { dryRun: false })).toEqual({ ok: true });

    expect(evaluateCadenceWaiver(policy, { priority: 'P0', reason: 'try' })).toEqual({ critical: true, waivable: false, why: 'P0' });
    expect(evaluateCadenceWaiver(policy, { priority: 'P1', must: true, reason: 'try' })).toEqual({ critical: true, waivable: false, why: 'MUST' });
    expect(evaluateCadenceWaiver(policy, { priority: 'P2', disposition: 'block', reason: 'try' })).toEqual({ critical: true, waivable: false, why: 'block' });
    expect(evaluateCadenceWaiver(policy, { priority: 'P2', security4: true, reason: 'try' })).toEqual({ critical: true, waivable: false, why: 'security-4' });
    expect(evaluateCadenceWaiver(policy, { priority: 'P2', reason: '' })).toEqual({ critical: false, waivable: false, why: 'waiver-reason-required' });
    expect(evaluateCadenceWaiver(policy, { priority: 'P2', reason: 'known-issue #123' })).toEqual({ critical: false, waivable: true, why: 'P2' });

    expect(isInWaiverWindow(policy, '2026-12-01T21:00:00.000Z', new Date('2026-12-01T18:59:00.000Z'))).toBe(false);
    expect(isInWaiverWindow(policy, '2026-12-01T21:00:00.000Z', new Date('2026-12-01T19:00:00.000Z'))).toBe(true);
    expect(isInWaiverWindow(policy, '2026-12-01T21:00:00.000Z', new Date('2026-12-01T21:00:00.000Z'))).toBe(false);
  });

  test('V3: fail-closed on missing file, bad version, inverted ordering, security-4 waivable, or non-data checklist ledger', () => {
    const dir = makeTempDir('cadence-v3-');
    expect(() => loadReleaseCadencePolicy(join(dir, 'missing.yaml'))).toThrow('release-cadence policy missing');

    const badVersion = { ...shippedRawDoc(), version: 2 }; // 출처: 내부 문서 `YAML-SYSTEM` §7 V3
    expect(() => parseReleaseCadencePolicy(stringifyYaml(badVersion))).toThrow('version must be 1');

    const badOrder = shippedRawDoc();
    badOrder.primary = { ...(badOrder.primary as Record<string, unknown>), hard_rehearsal_before_publish_minutes: 60 }; // 출처: 내부 문서 `YAML-SYSTEM` §7 V3
    badOrder.hard_rehearsal = { ...(badOrder.hard_rehearsal as Record<string, unknown>), before_publish_minutes: 60 }; // 출처: 내부 문서 `YAML-SYSTEM` §7 V3
    expect(() => parseReleaseCadencePolicy(stringifyYaml(badOrder))).toThrow('ordering violation');

    const badSec4 = shippedRawDoc();
    badSec4.waiver = { ...(badSec4.waiver as Record<string, unknown>), security4_waivable: true };
    expect(() => parseReleaseCadencePolicy(stringifyYaml(badSec4))).toThrow('security4_waivable must be false');

    const badLedger = shippedRawDoc();
    badLedger.checklist_ledger = { storage: 'yaml', command: 'eln release checklist' };
    expect(() => parseReleaseCadencePolicy(stringifyYaml(badLedger))).toThrow('checklist_ledger.storage must be "data"');
  });

  test('OPS-RULES prose release cadence detector finds prose times and replacer leaves 0 prose cadence lines', () => {
    const sample = [
      '# OPS-RULES',
      '- 12: 발행 4시간 전 «하드 예행» — 실제 release run 경로를 publish 직전까지.',
      '- 컷 = 발행 2시간 전(06:00 판 → 04:00 · 18:00 판 → 16:00). 그 전까지 착지를 받는다.',
      '- 예행(하드 예행·critpath dry-run)은 컷보다 먼저 현재 main 으로 돌려 구멍을 미리 찾는다(06:00 판 → 전날 22:00 · 18:00 판 → 14:00).',
      '- 일반 규칙은 유지한다.',
    ].join('\n');

    const found = detectOpsRulesProseCadence(sample);
    expect(found.map(m => m.pattern)).toEqual([
      'hard-rehearsal-t-minus-4h',
      'cut-two-hours-before',
      'rehearsal-before-cut-prose',
    ]);
    const replaced = replaceOpsRulesProseCadence(sample);
    expect(replaced.replacedLines).toEqual([2, 3, 4]); // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
    expect(detectOpsRulesProseCadence(replaced.text)).toEqual([]);
    expect(replaced.text).toContain('graphs/policies/release-cadence.yaml');
    expect(replaced.text).toContain('- 일반 규칙은 유지한다.');
  });

  test('OPS-RULES detector catches daily / publish-night clock lists by structure and leaves decision-history lines alone', () => {
    const sample = [
      '- 12 (\u{1F451} 11-18 07:4x): 발행 4시간 전 «하드 예행» — 실제 release run 경로를 publish 직전까지 · 드라이런으로 갈음 금지.',
      '- **일일 판 기본 시각**(판마다 scheduled.tsv 에 줄로): 01:00 트래픽 컨트롤 + VM 켜기 · 02:00 하드 예행 · 04:30 트래픽 컨트롤 + VM 갱신 · 05:15 착지 마감 · 05:30 컷·실 런 · 07:00 발행 · ~08:30 VM 끄기.',
      '**발행 밤** 01:00 T-1h 트래픽 컨트롤 + VM 4h · 02:00 하드 예행 · 04:30 트래픽 컨트롤 · 05:15 착지 마감 · 05:30 컷 · 07:00 발행 · 07:00 직후 데모 호스트 전환·스모크.',
      '- 새 판 시각: 03:00 트래픽 컨트롤 · 03:30 하드 예행 · 06:00 컷 · 08:00 발행.',
      '- 11-12 07:58 \u{1F451}: 0.3.11 = 01:00 트래픽 컨트롤 · 02:00 하드 예행 · 05:30 컷 · 09:00 상한보다 해결 우선',
      '- (\u{1F451} 11-12 10:00) 0.3.12 = 긴급 외과 판 11:00 발행 · 원래 판은 06:00 시각표 그대로.',
      '- 국면 기준(0.3.34 밤): ~02:00 구현 → 02:00~04:00 수확 → 04:00~04:30 컷 준비 → 06:00 발행 → 안정화.',
      '- 매일 03:10 OP 하루 회고 → 07:00 아침 보고.',
    ].join('\n');

    const found = detectOpsRulesProseCadence(sample);
    expect(found.map(m => [m.line, m.pattern])).toEqual([
      [1, 'hard-rehearsal-t-minus-4h'],
      [2, 'daily-default-clock-list'],
      [3, 'publish-night-clock-list'],
      [4, 'cadence-clock-list'],
    ]);
    const replaced = replaceOpsRulesProseCadence(sample);
    expect(replaced.replacedLines).toEqual([1, 2, 3, 4]);
    expect(detectOpsRulesProseCadence(replaced.text)).toEqual([]);
    const before = sample.split('\n');
    const after = replaced.text.split('\n');
    expect(after.length).toBe(8);
    expect(after.slice(4)).toEqual(before.slice(4));
    expect(after[1]).toBe('- 로직(daily-default-clock-list): `graphs/policies/release-cadence.yaml` (발행 주기 정본 · 산문 시각 삭제)');
  });
});
