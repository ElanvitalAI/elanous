// SIM-WORLD supervisors · OP-RHYTHM-ONE-PULSE (0.4.7 · P1 · SCHEDULE-TIME-MAP.md):
// Synthetic clock, KPI incident and measurement ports. The real trigger registry, retro node,
// pulse predicate and seat turn consumers run against an isolated filesystem.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { PulseMeasure } from '../../../loops/op-pulse.js';
import { deliverPulseTurn, pulseDueNow, runPulse, type PulseExtra, type PulseProbes } from '../../../loops/op-pulse-run.js';
import { auditOpWakeRhythm, retroHourStamp } from '../../../loops/op-rhythm-one-pulse.js';
import { retroDraft } from '../../../loops/trigger-nodes.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { loadReleaseWindowQuietPolicy } from '../../../loops/release-window-quiet.js';
import { appendDiverted } from '../../../msg/diverted-mail.js';
import { pulsePaths } from '../../../loops/op-pulse.js';
import { createPulseInboxWatcher } from '../../../seat/seat-pulse-inbox.js';
import { createSelfWakeCoachFeed, RETRO_TURN_STALE_DROP_MS } from '../../../tui/self-wake-coach-feed.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const RHYTHM_PATH = join(REPO_ROOT, 'graphs', 'triggers', 'op-pulse.rhythm.yaml');
const DAY_START = Date.parse('2026-12-01T00:00:00.000Z');
const MIN = 60_000;

async function runOpRhythmOnePulse(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-op-rhythm-${ctx.seed}-`));
  try {
    const hourlyPath = 'graphs/triggers/op-hourly-retro.yaml';
    const hourlyDecl = readTriggerDecl(hourlyPath, REPO_ROOT);
    const retroInput = (path: string): Record<string, unknown> => {
      const graph = parseYaml(readFileSync(join(REPO_ROOT, path), 'utf8')) as { nodes: Array<{ node_id: string; recipe?: string; input?: Record<string, unknown> }> };
      const nodes = graph.nodes.filter((n) => n.recipe === 'cmd:trigger-retro-draft');
      if (nodes.length !== 1 || !nodes[0]?.input) throw new Error(`expected one retro node with input in ${path}`);
      return nodes[0].input;
    };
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
    const firedWindows: string[] = [];
    const opened: Array<{ at: string; origin: string; body: string }> = [];
    const diverted = join(root, 'diverted');
    const inbox = pulsePaths(seatState, stateRoot, '').inbox;
    const watcher = createPulseInboxWatcher({
      inboxPath: inbox, consumedPath: join(root, 'consumed'), hourlyRetro: { seat: 'OP', staleAfterMs: RETRO_TURN_STALE_DROP_MS, root: diverted, now: () => +currentNow },
      setTimer: () => 0, clearTimer: () => {},
      startTurnIfIdle: (body, options) => {
        opened.push({ at: currentNow.toISOString(), origin: options.origin, body });
        return { opened: true, turnId: String(opened.length) };
      },
    });
    const feed = createSelfWakeCoachFeed({
      seat: 'OP', root: diverted, now: () => +currentNow, schedule: () => false, enqueuePassive: () => {},
      openRetroTurn: (body) => { opened.push({ at: currentNow.toISOString(), origin: 'retro', body }); return true; },
    });
    const incidentAt = '2026-12-01T09:11:00.000Z';
    probes.kpiEvent = (lastPulseAt, now) => now.toISOString() === incidentAt && lastPulseAt !== incidentAt
      ? { key: 'kpi:synthetic-drop', evidence: 'Synthetic KPI incident' } : null;
    const db = openTriggerRegistry(stateRoot);
    try {
      registerTrigger(db, hourlyDecl, { now: currentNow });
      const quietWindowPolicy = loadReleaseWindowQuietPolicy(REPO_ROOT);
      for (let hour = 0; hour < 24; hour++) {
        const isNight = hour >= 1 && hour < 6;
        if (!isNight) activeHours.push(retroHourStamp(new Date(DAY_START + hour * 60 * MIN)).key);
        const modePath = join(seatState, 'OP', 'tools', '.tg-op', 'mode');
        mkdirSync(join(seatState, 'OP', 'tools', '.tg-op'), { recursive: true });
        writeFileSync(modePath, hour === 10 ? 'away\n' : 'active\n', 'utf8');

        for (const minute of [0, 11, 15, 30, 45]) {
          currentNow = new Date(DAY_START + (hour * 60 + minute) * MIN);
          const window = currentNow.toISOString();
          if (minute === 11) {
            await tickTriggers(db, {
              now: () => currentNow, vars: { stateRoot, seatState }, quietWindowPolicy,
              postCard: async () => 'card', scheduleAction: async () => {},
              runGraph: async (decl, input, runId) => {
                firedWindows.push(input.window);
                const result = retroDraft({ graphId: decl.graphId, runId, input, nodeInput: hourlyRetroInput }, {
                  now: () => currentNow, run: () => ({ status: 0, stdout: '4\n', stderr: '' }),
                  proxyReport: () => [], enqueueTurn: (entry) => appendDiverted('retro-turn', entry, diverted),
                });
                return { status: result.outcome === 'ok' ? 'done' : 'failed', runId };
              },
            });
          }

          const paths = { seatState, stateRoot, rhythmPath: RHYTHM_PATH };
          const due = await pulseDueNow(probes, paths);
          if (due.met) {
            const res = await runPulse(probes, { ...paths, window, stage: 'live' });
            if (res.outcome === 'turn' && res.brief) {
              wakesByHour.set(hour, (wakesByHour.get(hour) ?? 0) + 1);
              briefHasSection0 ||= res.brief.includes('gh-budget-refused');
              deliverPulseTurn({ ...paths, window, stage: 'live', brief: res.brief, runId: window, now: currentNow, shadowDir: root });
            }
          }
          watcher.poll();
          feed.tick();
        }
      }
    } finally {
      db.close();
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
      hourlyDrafts: firedWindows.length,
      mergedTurns: opened.filter(turn => turn.origin === 'pulse' && turn.body.includes('Bloom level 4')).length,
      briefHasSection0,
      retroHasSection0,
      auditOk: audit.ok,
    });

    if (maxBuildWakesPerHour > 2) return { ok: false, reason: 'build-wakes-over-cap', diff: `maxBuildWakesPerHour=${maxBuildWakesPerHour}` };
    if (awayHourWakes !== 2) return { ok: false, reason: 'away-cadence-mismatch', diff: `expected 2 wakes in away hour 10, got ${awayHourWakes}` };
    if (!briefHasSection0) return { ok: false, reason: 'pulse-brief-missing-section-0', diff: 'brief lacked Section 0 log/signal analysis' };
    if (!retroHasSection0) return { ok: false, reason: 'retro-file-missing-section-0', diff: 'retro file lacked Section 0 header' };
    const expectedWindows = Array.from({ length: 24 }, (_, hour) => new Date(DAY_START + (hour * 60 + 11) * MIN).toISOString());
    const retroTurns = opened.filter(turn => turn.body.includes('Bloom level 4'));
    const incidentTurns = opened.filter(turn => turn.at === incidentAt);
    if (JSON.stringify(firedWindows) !== JSON.stringify(expectedWindows) || retroFiles.length !== 24
      || JSON.stringify(retroTurns.map(turn => turn.at)) !== JSON.stringify(expectedWindows)) {
      return { ok: false, reason: 'hourly-retro-cadence', diff: JSON.stringify({ firedWindows, retroFiles, retroTurns: retroTurns.map(turn => turn.at) }) };
    }
    if (incidentTurns.length !== 1 || incidentTurns[0]?.origin !== 'pulse' || !incidentTurns[0].body.includes('Bloom level 5')
      || !retroTurns.some(turn => turn.origin === 'retro')) {
      return { ok: false, reason: 'hourly-retro-turn-merge', diff: JSON.stringify(incidentTurns) };
    }
    if (!audit.ok) return { ok: false, reason: 'rhythm-audit-failed', diff: JSON.stringify(audit) };
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-OP-RHYTHM-ONE-PULSE',
    title: 'HOURLY-RETRO-DECOUPLE-PULSE: hourly :11 drafts through quiet hours and one shared turn for a coincident KPI incident',
    run: runOpRhythmOnePulse,
  },
];
