// SIM-WORLD supervisors · INCIDENT-MODE (0.4.6 P1 · OP)
// Proves codified emergency incident mode lifecycle: open with commander & alert broadcast, land/rail freeze
// with emergency-repair cell override, info mail batching (alert/P0/crown-directive unfolded), 10-minute report
// cadence tracking, and close unfreezing with mandatory retro markdown generation.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runIncidentCli } from '../../../cli/incident-cli.js';
import {
  checkIncidentFreeze,
  checkIncidentReportDue,
  defaultIncidentModePolicyPath,
  loadIncidentModePolicy,
  shouldBatchInfoMailDuringIncident,
} from '../../../ops/incident-mode.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_PATH = defaultIncidentModePolicyPath(REPO);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneIncidentMode(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const stateRoot = join(ctx.universeRoot, `incident-mode-s${seed}`);
  const policy = loadIncidentModePolicy(POLICY_PATH);
  let clockMs = Date.parse('2026-12-01T10:00:00Z') + seed * 60_000;
  const alerts: string[] = [];
  const notices: string[] = [];

  const deps = {
    stateRoot,
    policyPath: POLICY_PATH,
    defaultSeat: 'OP',
    seats: ['TC', 'DSP', 'REL', 'GUARDIAN'],
    postMail: (m: { body: string }) => alerts.push(m.body),
    notify: (line: string) => notices.push(line),
    now: () => new Date(clockMs),
  };

  const openRes = runIncidentCli(
    ['open', '--id', `inc-s${seed}`, '--commander', 'TC', '--summary', `sim emergency seed=${seed}`, '--cell', `FIX-S${seed}`],
    deps,
  );
  if (openRes.exitCode !== 0 || alerts.length !== 4) {
    return fail('open-failed', `rc=${openRes.exitCode} alerts=${alerts.length}`);
  }
  if (!checkIncidentFreeze(stateRoot, 'land').frozen || !checkIncidentFreeze(stateRoot, 'rail').frozen) {
    return fail('freeze-not-active', 'land and rail must both freeze during open incident');
  }
  if (checkIncidentFreeze(stateRoot, 'land', { emergencyRepairCell: `FIX-S${seed}` }).frozen) {
    return fail('emergency-override-blocked', 'designated emergency repair cell must bypass freeze');
  }
  if (!shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info' })
    || shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'alert' })
    || shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info', crownDirective: 'CD-SIM' })) {
    return fail('mail-batch-rule-mismatch', 'info must batch while alert and crown-directive stay unfolded');
  }

  // Advance 10m -> cadence overdue -> emit report -> cadence resets
  clockMs += policy.reportCadenceMinutes * 60_000;
  if (!checkIncidentReportDue(stateRoot, new Date(clockMs)).overdue) {
    return fail('cadence-not-overdue', 'expected report due at +10m');
  }
  const repRes = runIncidentCli(
    ['report', '--by', 'TC', '--status', 'fix verified', '--next', 'close incident', '--eta', '5m'],
    deps,
  );
  if (repRes.exitCode !== 0 || checkIncidentReportDue(stateRoot, new Date(clockMs)).overdue) {
    return fail('report-failed', repRes.output);
  }

  clockMs += 5 * 60_000;
  const closeRes = runIncidentCli(
    ['close', '--by', 'TC', '--root-cause', `sim-root-${seed}`, '--root-cause-cell', `FU-S${seed}`],
    deps,
  );
  const retroPath = join(stateRoot, 'incident-mode', 'retro', `inc-s${seed}.md`);
  if (closeRes.exitCode !== 0 || checkIncidentFreeze(stateRoot, 'land').frozen || !existsSync(retroPath)) {
    return fail('close-or-retro-failed', `rc=${closeRes.exitCode} retroExists=${existsSync(retroPath)}`);
  }

  ctx.recorder.event('sup:incident-mode', {
    seed,
    engine: ctx.engine,
    alertsSent: alerts.length,
    noticesSent: notices.length,
    retroPath,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'INCIDENT-MODE',
    title: 'INCIDENT-MODE: open/freeze/override/batch/10m-report/close+retro lifecycle passes across 5 seeds',
    run: sceneIncidentMode,
  },
];
