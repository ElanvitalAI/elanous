// SIM-WORLD supervisors · INCIDENT-MODE (0.4.6 P1 · OP)
// Proves codified emergency incident mode lifecycle: open with commander & alert broadcast, steward priority
// routing, land/rail freeze with emergency-repair cell override, info mail batching (alert/P0/crown-directive
// unfolded), 10-minute report cadence tracking, close unfreezing + retro archival, ledger preservation, and
// write/read failure injection guards.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runIncidentCli } from '../../../cli/incident-cli.js';
import { liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { liveWorkNextDeps } from '../../../steward/space/work-next-cli.js';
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
  const stewardDeps = liveWorkNextDeps('TC', {
    version: '9.9.9',
    stateRoot,
    ctx: { ...liveWorkNextContext(clockMs), priority: () => ({ order: ['NORMAL-A', `FIX-S${seed}`] }) },
  });
  if (stewardDeps.priorityOrder?.()?.[0] !== `FIX-S${seed}`) {
    return fail('steward-priority-mismatch', `got=${JSON.stringify(stewardDeps.priorityOrder?.())}`);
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

  // Write failure injection (EISDIR on retro target) -> records failure & preserves active state
  const activePath = join(stateRoot, 'incident-mode', 'active.json');
  const activeSnapshot = readFileSync(activePath, 'utf8');
  const blockedRetro = join(stateRoot, 'incident-mode', 'retro', `inc-s${seed}.md`);
  mkdirSync(blockedRetro, { recursive: true });
  const writeFailRes = runIncidentCli(
    ['close', '--by', 'TC', '--root-cause', 'blocked-retro-write'],
    deps,
  );
  rmSync(blockedRetro, { recursive: true, force: true });
  if (writeFailRes.exitCode === 0 || readFileSync(activePath, 'utf8') !== activeSnapshot) {
    return fail('write-failure-not-preserved', `rc=${writeFailRes.exitCode}`);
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

  // Read failure injection on corrupt active.json -> fails closed, blocks overwrite, logs failure without losing prior ledger
  writeFileSync(activePath, '{corrupt-sim-json', 'utf8');
  const readFailStatus = runIncidentCli(['status'], deps);
  const readFailOpen = runIncidentCli(['open', '--id', `inc-overwrite-${seed}`, '--commander', 'TC', '--summary', 'blocked'], deps);
  const readFailFrozen = checkIncidentFreeze(stateRoot, 'land', { emergencyRepairCell: `FIX-S${seed}` }).frozen;
  rmSync(activePath, { force: true });
  const ledgerEvents = readFileSync(join(stateRoot, 'incident-mode', 'ledger.jsonl'), 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line) as { event: string }).map((e) => e.event);
  for (const required of ['incident.opened', 'incident.report', 'incident.write-failed', 'incident.closed', 'incident.read-failed']) {
    if (!ledgerEvents.includes(required)) {
      return fail('ledger-missing-event', `${required} missing in ${JSON.stringify(ledgerEvents)}`);
    }
  }
  if (readFailStatus.exitCode === 0 || readFailOpen.exitCode === 0 || !readFailFrozen) {
    return fail('read-failure-not-fail-closed', `status=${readFailStatus.exitCode} open=${readFailOpen.exitCode} frozen=${readFailFrozen}`);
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
