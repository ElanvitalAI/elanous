// SIM-WORLD supervisors · SIM-RECORD-REPLAY (0.4.9 P0):
// Verifies de-identified incident recording (--from window), zero-secret/zero-PII DLP verification,
// fidelity shape reuse, and orphan-chrome incident fixture replay across seeds 1-5 on legacy & graph.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  loadRecordedScene,
  recordIncidentScene,
  replayRecordedScene,
  verifyZeroSecretsOrPii,
  type RawRuntimeEvent,
} from '../record-replay.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const ORPHAN_CHROME_SCENE = join(
  REPO_ROOT,
  'src/ux-sim/sim-world/recordings/orphan-chrome-incident.json',
);

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runSimRecordReplayScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // 1. Verify checked-in orphan headless-chrome incident scene is DLP-clean and replays PASS.
  const fixtureRaw = readFileSync(ORPHAN_CHROME_SCENE, 'utf8');
  const fixtureDlp = verifyZeroSecretsOrPii(fixtureRaw);
  if (!fixtureDlp.clean) return fail('fixture-dlp-violation', fixtureDlp);

  const fixtureScene = loadRecordedScene(ORPHAN_CHROME_SCENE);
  const fixtureReplay = await replayRecordedScene(fixtureScene);
  if (!fixtureReplay.ok || !fixtureReplay.fidelityPassed || fixtureReplay.finalOrphanCount !== 0) {
    return fail('orphan-chrome-replay-failed', fixtureReplay);
  }

  // 2. Record a seeded synthetic incident stream containing secrets + PII + host names and verify
  //    de-identification (0 DLP findings), fidelity shape check, and deterministic replay PASS.
  const rawEvents: RawRuntimeEvent[] = [
    {
      ts: '2026-12-01T09:00:00.000Z',
      kind: 'host.resource.sample',
      actor: 'resource-monitor',
      host: `node-seed-${ctx.seed}`,
      email: `ops${ctx.seed}@example.test`,
      token: `ghp_${'a'.repeat(24)}${ctx.seed}xyz`,
      orphanCount: ctx.seed + 1,
      outcome: 'alert-raised',
      state: 'degraded',
      deviceResponse: {
        host: `node-seed-${ctx.seed}`,
        orphanCount: ctx.seed + 1,
        engine: ctx.engine,
      },
    },
    {
      ts: '2026-12-01T09:01:00.000Z',
      kind: 'remediation.exec',
      actor: 'guardian',
      host: `node-seed-${ctx.seed}`,
      orphanCount: 0,
      collateralKills: 0,
      outcome: 'orphans-terminated',
      terminalState: 'resolved',
    },
  ];

  const recorded = recordIncidentScene({
    from: '2026-12-01T08:55:00.000Z..2026-12-01T09:05:00.000Z',
    id: `orphan-chrome-seed-${ctx.seed}`,
    events: rawEvents,
    fidelitySamples: [
      {
        deviceId: 'fake-process-table',
        label: 'seeded-process-snapshot',
        response: { host: `node-seed-${ctx.seed}`, orphanCount: ctx.seed + 1, engine: ctx.engine },
      },
    ],
  });

  if (recorded.anonymization.dlpFindings !== 0) return fail('recorded-dlp-nonzero', recorded.anonymization);
  if (recorded.anonymization.secretCountRedacted < 1 || recorded.anonymization.piiCountRedacted < 1) {
    return fail('redaction-counts-missing', recorded.anonymization);
  }

  const replay = await replayRecordedScene(recorded);
  if (!replay.ok || !replay.dlpClean || !replay.fidelityPassed) {
    return fail('recorded-scene-replay-failed', replay);
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SIM-RECORD-REPLAY-ORPHAN-CHROME',
    title: 'SIM-RECORD-REPLAY records de-identified incident windows (0 secrets/PII), reuses fidelity shapes, and replays the orphan headless-chrome incident PASS',
    run: runSimRecordReplayScenario,
  },
];
