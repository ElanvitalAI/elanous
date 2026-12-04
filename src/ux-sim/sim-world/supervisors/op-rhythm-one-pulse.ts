// SIM-WORLD supervisors · OP-RHYTHM-ONE-PULSE (0.4.7 · P1 · SCHEDULE-TIME-MAP.md):
// Walks a 24-hour clock across night (01..05) and build (00, 06..23) hours driving the REAL
// pulseDueNow, runPulse, retroDraft, and auditOpWakeRhythm doors:
//   - build phase fires <= 2/h (exact 1/h normal build, 2/h away mode)
//   - op-pulse brief embeds Section 0 federation log/signal analysis + Sections 1-5 retro brief
//   - independent hourly retro writes all 24 hours; the pulse fallback skips night
//   - auditOpWakeRhythm confirms zero op-cron-fire/op-hourly-retro-send lines, build wakes <= 2/h, 0 missing retro hours
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { PulseMeasure } from '../../../loops/op-pulse.js';
import { pulseDueNow, runPulse, type PulseExtra, type PulseProbes } from '../../../loops/op-pulse-run.js';
import { auditOpWakeRhythm, retroHourStamp } from '../../../loops/op-rhythm-one-pulse.js';
import { retroDraft } from '../../../loops/trigger-nodes.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const RHYTHM_PATH = join(REPO_ROOT, 'graphs', 'triggers', 'op-pulse.rhythm.yaml');
const DAY_START = Date.parse('2026-12-01T00:00:00.000Z');
const MIN = 60_000;

async function runOpRhythmOnePulse(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-op-rhythm-${ctx.seed}-`));
  try {
    const pulseDecl = readTriggerDecl('graphs/triggers/op-pulse.yaml', REPO_ROOT);
    const hourlyPath = 'graphs/triggers/op-hourly-retro.yaml';
    const hourlyDecl = readTriggerDecl(hourlyPath, REPO_ROOT);
    if (hourlyDecl.cron !== '0 * * * *') return { ok: false, reason: 'hourly-trigger-changed', diff: `cron=${hourlyDecl.cron}` };
    const retroInput = (path: string): Record<string, unknown> => {
      const graph = parseYaml(readFileSync(join(REPO_ROOT, path), 'utf8')) as { nodes: Array<{ node_id: string; recipe?: string; input?: Record<string, unknown> }> };
      const nodes = graph.nodes.filter((n) => n.recipe === 'cmd:trigger-retro-draft');
      if (nodes.length !== 1 || !nodes[0]?.input) throw new Error(`expected one retro node with input in ${path}`);
      return nodes[0].input;
    };
    const pulseRetroInput = retroInput('graphs/triggers/op-pulse.yaml');
    const hourlyRetroInput = retroInput(hourlyPath);
    const seatState = join(root, 'seat-state');
    const stateRoot = join(root, 'state');
    mkdirSync(seatState, { recursive: true });
    mkdirSync(stateRoot, { recursive: true });

    let currentNow = new Date(DAY_START);
    const probes: PulseProbes = {
      now: () => currentNow,
      localHour: (d) => d.getUTCHours(),
      schedules: () => [],
      measure: async (now): Promise<{ measure: PulseMeasure; extra: PulseExtra }> => ({
        measure: {
          at: now.toISOString(),
          version: '0.4.7',
          landedPerH: 4, // below 10/h build target so pulse opens ONE unified turn
          greenPerH: 4,
          judgeQueue: 2,
          judgeWaitMedianMin: 12,
          budget: ['ok'],
          spaces: [{ space: 'TC', landedPerH: 4, greenPerH: 4, hands: 3, idleWithWork: 0, readyCells: 10, blockedCells: 0 }],
          unmeasured: [],
        },
        extra: {
          landed3hPerH: 4,
          green3hPerH: 4,
          readyBacklog: 10,
          openInScope: 10,
          demand: { newP0PerH: 0, baselineP0PerH: 1, activeRequirements: 0, readyBacklogGrowthPerH: 0 },
          gateWaitMin: 5,
          reviewWaitMin: 5,
          landQueue: 1,
        },
      }),
      crownMails: () => [],
      retroSignal: (now) => ({
        at: now.toISOString(),
        logEvents: [
          { event: 'gh-budget-refused', level: 'error', count: 8, prevCount: 2, owner: 'RES', silentFailure: true },
        ],
        fedAnomalies: ['slow-land:1'],
        busOverdueCount: 0,
        handsUpOpenCount: 1,
        judgeWaitMedianMin: 12,
        auditorViolations2h: [],
      }),
    };

    const wakesByHour = new Map<number, number>();
    const activeHours: string[] = [];
    let briefHasSection0 = false;
    let nightSkippedCount = 0;
    let hourlyDrafts = 0;
    let fallbackDuplicates = 0;
    let queuedTurns = 0;

    // Walk 24 hours in 15-minute steps (96 ticks).
    for (let step = 0; step < 96; step++) {
      currentNow = new Date(DAY_START + step * 15 * MIN);
      const hour = currentNow.getUTCHours();
      const isNight = hour >= 1 && hour < 6;
      const stamp = retroHourStamp(currentNow);
      if (!isNight && step % 4 === 0) activeHours.push(stamp.key);

      // Enable away mode during hour 10 to prove away cadence stays <= 2/h (30m) without op-cron-fire 5.
      const modePath = join(seatState, 'OP', 'tools', '.tg-op', 'mode');
      mkdirSync(join(seatState, 'OP', 'tools', '.tg-op'), { recursive: true });
      writeFileSync(modePath, hour === 10 ? 'away\n' : 'active\n', 'utf8');

      const draft = (graphId: string, nodeInput: Record<string, unknown>) => retroDraft(
        { graphId, runId: `sim-${graphId}-${step}`, input: { window: currentNow.toISOString(), stage: 'live', vars: { stateRoot, seatState } }, nodeInput },
        { now: () => currentNow, run: () => ({ status: 0, stdout: '4\n', stderr: '' }),
          proxyReport: () => ['- 대행 KPI: 최근 1시간 0건 · 누적 0건'], enqueueTurn: () => { queuedTurns++; } },
      );
      // The registry cron is independent of pulse due; run at each top of hour, including night.
      if (step % 4 === 0) {
        const hourly = draft(hourlyDecl.graphId, hourlyRetroInput);
        if (hourly.outcome !== 'ok' || hourly.drafted !== true) return { ok: false, reason: 'hourly-retro-failed', diff: JSON.stringify(hourly) };
        hourlyDrafts++;
      }

      const due = await pulseDueNow(probes, { seatState, stateRoot, rhythmPath: RHYTHM_PATH });
      if (!due.met) continue;

      const win = currentNow.toISOString();
      const res = await runPulse(probes, { seatState, stateRoot, rhythmPath: RHYTHM_PATH, window: win, stage: 'live' });
      if (res.outcome === 'turn') {
        wakesByHour.set(hour, (wakesByHour.get(hour) ?? 0) + 1);
        if (res.brief && res.brief.includes('0. 연방 로그·시그널 분석') && res.brief.includes('gh-budget-refused')) {
          briefHasSection0 = true;
        }
      }

      const drafted = draft(pulseDecl.graphId, pulseRetroInput);
      if (drafted.outcome !== 'ok') return { ok: false, reason: 'pulse-retro-failed', diff: JSON.stringify(drafted) };
      if (isNight && drafted.drafted === false && String(drafted.why).includes('skipped during')) nightSkippedCount += 1;
      if (!isNight && drafted.drafted === false && String(drafted.why).includes('already in the file')) fallbackDuplicates += 1;
    }

    const retroDir = join(seatState, 'OP', 'retro');
    const retroFiles = existsSync(retroDir) ? readdirSync(retroDir).filter((f) => f.endsWith('.md')).sort() : [];
    const maxBuildWakesPerHour = Math.max(0, ...[...wakesByHour.entries()].filter(([h]) => h < 1 || h >= 6).map(([, c]) => c));
    const awayHourWakes = wakesByHour.get(10) ?? 0;

    // Verify drafted retro file contains Section 0 header.
    const sampleRetroText = retroFiles[0] ? readFileSync(join(retroDir, retroFiles[0]), 'utf8') : '';
    const retroHasSection0 = sampleRetroText.includes('### 0. 연방 로그·시그널 분석');

    const audit = auditOpWakeRhythm({
      crontabLines: [
        '*/2 * * * * eln loop trigger tick',
        '* * * * * eln loop guardian deadman',
        '*/10 * * * * eln hq heartbeat',
      ],
      opWakesInBuildHour: maxBuildWakesPerHour,
      retroFiles24h: retroFiles,
      activeHours24h: activeHours,
    });

    ctx.recorder.event('sup:op-rhythm-one-pulse', {
      seed: ctx.seed,
      maxBuildWakesPerHour,
      awayHourWakes,
      retroFilesCount: retroFiles.length,
      activeHoursCount: activeHours.length,
      nightSkippedCount,
      hourlyDrafts,
      fallbackDuplicates,
      queuedTurns,
      briefHasSection0,
      retroHasSection0,
      auditOk: audit.ok,
    });

    if (maxBuildWakesPerHour > 2) return { ok: false, reason: 'build-wakes-over-cap', diff: `maxBuildWakesPerHour=${maxBuildWakesPerHour}` };
    if (awayHourWakes !== 2) return { ok: false, reason: 'away-cadence-mismatch', diff: `expected 2 wakes in away hour 10, got ${awayHourWakes}` };
    if (!briefHasSection0) return { ok: false, reason: 'pulse-brief-missing-section-0', diff: 'brief lacked Section 0 log/signal analysis' };
    if (!retroHasSection0) return { ok: false, reason: 'retro-file-missing-section-0', diff: 'retro file lacked Section 0 header' };
    if (nightSkippedCount < 1) return { ok: false, reason: 'night-retro-not-skipped', diff: `nightSkippedCount=${nightSkippedCount}` };
    if (hourlyDrafts !== 24 || retroFiles.length !== 24 || queuedTurns !== 24 || fallbackDuplicates < 1) return { ok: false, reason: 'hourly-retro-dedupe-mismatch', diff: JSON.stringify({ hourlyDrafts, files: retroFiles.length, queuedTurns, fallbackDuplicates }) };
    if (!audit.ok) return { ok: false, reason: 'rhythm-audit-failed', diff: JSON.stringify(audit) };
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-OP-RHYTHM-ONE-PULSE',
    title: 'OP-RHYTHM-ONE-PULSE: 24h unified op-pulse rhythm (build <= 2/h, away 30m, retro/<YYYYMMDD>-<HH>.md all 24 hours, Section 0 log/signal in pulse body, 0 legacy crons)',
    run: runOpRhythmOnePulse,
  },
];
