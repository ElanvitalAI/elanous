import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { registerIncidentCommand, runIncidentCli } from '../cli/incident-cli.js';
import { railDesiredPin, railLedgerRun, registerRailLedgerCommand } from '../cli/rail-ledger-cli.js';
import { dispatchPinnedRail, pinDesiredSha, rollbackDesiredSha } from '../kit/stage-ledger/rail-desired.js';
import { tickLand } from '../land-graph/land-graph.js';
import { MsgStore } from '../msg/msg-store.js';
import { ALL_SEAT_BELL, readSeatBell, seatBellPath } from '../msg/seat-bell.js';
import { liveWorkNextContext } from '../kit/work-pull/board-walk-live.js';
import { liveWorkNextDeps } from '../steward/space/work-next-cli.js';
import {
  checkIncidentFreeze,
  checkIncidentReportDue,
  closeIncident,
  defaultIncidentModePolicyPath,
  loadIncidentModePolicy,
  openIncident,
  shouldBatchInfoMailDuringIncident,
} from './incident-mode.js';

const REPO = resolve(import.meta.dir, '../..');
const POLICY_PATH = defaultIncidentModePolicyPath(REPO);
const dirs: string[] = [];
const savedExitCode = process.exitCode;
afterEach(() => {
  process.exitCode = savedExitCode ?? 0;
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('INCIDENT-MODE', () => {
  test('full open -> freeze/batch -> assign -> 10m report cadence -> close & retro lifecycle', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'incident-mode-'));
    dirs.push(stateRoot);
    const policy = loadIncidentModePolicy(POLICY_PATH);
    expect(policy.reportCadenceMinutes).toBe(10);

    const mails: Array<{ to: string; kind: string; body: string }> = [];
    const notifications: string[] = [];
    let clockMs = Date.parse('2026-12-01T08:00:00Z');
    const deps = {
      stateRoot,
      policyPath: POLICY_PATH,
      defaultSeat: 'OP',
      seats: ['TC', 'DSP', 'REL'],
      postMail: (m: { to: string; kind: 'alert'; body: string }) => mails.push({ to: m.to, kind: m.kind, body: m.body }),
      notify: (line: string) => notifications.push(line),
      now: () => new Date(clockMs),
    };

    // Normal ops before open
    expect(checkIncidentFreeze(stateRoot, 'land').frozen).toBe(false);
    expect(checkIncidentFreeze(stateRoot, 'rail').frozen).toBe(false);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info' })).toBe(false);

    // Open incident via CLI
    const opened = runIncidentCli(
      ['open', '--id', 'incident-0800', '--commander', 'TC', '--summary', 'landing train stalled', '--cell', 'HOTFIX-1'],
      deps,
    );
    expect(opened.exitCode).toBe(0);
    expect(mails.length).toBe(3);
    expect(mails.every((m) => m.kind === 'alert' && m.body.includes('[긴급 P0]'))).toBe(true);
    expect(notifications.length).toBe(1);

    // Second concurrent open fails closed
    const dup = runIncidentCli(['open', '--summary', 'another incident'], deps);
    expect(dup.exitCode).toBe(1);
    expect(dup.output).toContain('already active');

    // Unauthorized opener fails closed on fresh state
    const unauthRoot = mkdtempSync(join(tmpdir(), 'incident-unauth-'));
    dirs.push(unauthRoot);
    const unauth = runIncidentCli(['open', '--by', 'HAND-99', '--summary', 'unauthorized'], { ...deps, stateRoot: unauthRoot });
    expect(unauth.exitCode).toBe(1);
    expect(unauth.output).toContain('not authorized');

    // Land & rail are frozen for normal work, allowed only for emergency repair cell override
    expect(checkIncidentFreeze(stateRoot, 'land').frozen).toBe(true);
    expect(checkIncidentFreeze(stateRoot, 'rail').frozen).toBe(true);
    expect(checkIncidentFreeze(stateRoot, 'land', { emergencyRepairCell: 'OTHER-CELL' }).frozen).toBe(true);
    expect(checkIncidentFreeze(stateRoot, 'land', { emergencyRepairCell: 'HOTFIX-1' })).toMatchObject({
      frozen: false,
      emergencyOverride: true,
    });

    // Assign extra emergency cell as commander
    const assigned = runIncidentCli(['assign', '--by', 'TC', '--cell', 'HOTFIX-2'], deps);
    expect(assigned.exitCode).toBe(0);
    expect(checkIncidentFreeze(stateRoot, 'land', { emergencyRepairCell: 'HOTFIX-2' }).frozen).toBe(false);

    // Info mail is batched; alert/P0/crown-directive remain unfolded
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info' })).toBe(true);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'report' })).toBe(true);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'alert' })).toBe(false);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info', priority: 2 })).toBe(false);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info', crownDirective: 'CD-1' })).toBe(false);

    // 10-minute cadence check: not due at +9m, due at +10m
    clockMs += 9 * 60_000;
    expect(checkIncidentReportDue(stateRoot, new Date(clockMs)).overdue).toBe(false);
    clockMs += 1 * 60_000;
    expect(checkIncidentReportDue(stateRoot, new Date(clockMs)).overdue).toBe(true);

    // Commander emits report -> resets 10m clock
    const rep = runIncidentCli(
      ['report', '--by', 'TC', '--status', 'hotfix running pregate', '--next', 'land HOTFIX-1', '--eta', '15m'],
      deps,
    );
    expect(rep.exitCode).toBe(0);
    expect(rep.output).toContain('[긴급보고 #1 · incident-0800]');
    expect(checkIncidentReportDue(stateRoot, new Date(clockMs)).overdue).toBe(false);

    // Close incident -> unfreezes land/rail, emits [해제] alerts, writes retro markdown
    clockMs += 5 * 60_000;
    const closed = runIncidentCli(
      ['close', '--by', 'TC', '--root-cause', 'corrupt cache lock', '--root-cause-cell', 'CACHE-LOCK-FIX'],
      deps,
    );
    expect(closed.exitCode).toBe(0);
    expect(checkIncidentFreeze(stateRoot, 'land').frozen).toBe(false);
    expect(checkIncidentFreeze(stateRoot, 'rail').frozen).toBe(false);
    expect(shouldBatchInfoMailDuringIncident(stateRoot, policy, { kind: 'info' })).toBe(false);
    expect(mails.length).toBe(6);
    expect(mails.slice(3).every((m) => m.body.includes('[해제]'))).toBe(true);

    const retroPath = join(stateRoot, 'incident-mode', 'retro', 'incident-0800.md');
    expect(existsSync(retroPath)).toBe(true);
    const retro = readFileSync(retroPath, 'utf8');
    expect(retro).toContain('corrupt cache lock');
    expect(retro).toContain('CACHE-LOCK-FIX');
    expect(retro).toContain('hotfix running pregate');

    const statusAfter = runIncidentCli(['status'], deps);
    expect(statusAfter.output).toContain('INCIDENT CLOSED');
  });

  test('wires Commander CLI, land/rail freeze with emergency override, steward priority, and info-mail batching', async () => {
    const root = mkdtempSync(join(tmpdir(), 'incident-wire-'));
    dirs.push(root);
    const policy = loadIncidentModePolicy(POLICY_PATH);

    // 1. Commander CLI registration (`eln incident open | assign | report | status | close`)
    const prog = new Command();
    prog.exitOverride();
    const out: string[] = [];
    const err: string[] = [];
    const mails: Array<{ to: string; kind: string; body: string }> = [];
    const alerts: string[] = [];
    let nowMs = Date.parse('2026-12-02T04:00:00Z');
    registerIncidentCommand(prog, {
      stateRoot: root,
      policyPath: POLICY_PATH,
      defaultSeat: 'OP',
      seats: ['TC', 'DSP'],
      postMail: (m) => mails.push({ to: m.to, kind: m.kind, body: m.body }),
      notify: (line) => alerts.push(line),
      now: () => new Date(nowMs),
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });

    await prog.parseAsync(['node', 'eln', 'incident', 'open', '--id', 'inc-live-1', '--commander', 'TC', '--summary', 'rail smoke fail', '--cell', 'HOTFIX-1', '--json']);
    expect(process.exitCode).toBe(0);
    expect(err).toEqual([]);
    expect(mails.length).toBe(2);
    expect(alerts.length).toBe(1);

    await prog.parseAsync(['node', 'eln', 'incident', 'assign', '--by', 'TC', '--cell', 'HOTFIX-2,HOTFIX-3', '--json']);
    expect(process.exitCode).toBe(0);

    // 2. Steward priority routing places emergency repair cells first ahead of normal pool order
    const baseCtx = liveWorkNextContext(nowMs);
    const stewardDeps = liveWorkNextDeps('TC', {
      version: '9.9.9',
      stateRoot: root,
      ctx: { ...baseCtx, priority: () => ({ order: ['NORMAL-1', 'HOTFIX-2', 'NORMAL-2'] }) },
    });
    expect(stewardDeps.priorityOrder?.()).toEqual([
      'HOTFIX-1',
      'HOTFIX-2',
      'HOTFIX-3',
      'NORMAL-1',
      'NORMAL-2',
    ]);

    // 3. Land graph freezes non-emergency PRs while allowing designated emergency-cell repair PRs
    const shaA = 'a'.repeat(40);
    const shaB = 'b'.repeat(40);
    const prs = [
      { number: 49001, head: shaA, base: 'main', draft: false, state: 'OPEN' as const, title: 'normal feat', author: 'HAND-AGY-5', files: ['src/a.ts'] },
      { number: 49002, head: shaB, base: 'main', draft: false, state: 'OPEN' as const, title: 'hotfix', author: 'HAND-AGY-5', files: ['src/b.ts'] },
    ];
    const landed: number[] = [];
    const tickRes = await tickLand({
      now: () => new Date(nowMs),
      stateRoot: root,
      mode: 'live',
      synthetic: true,
      slots: 4,
      listPrs: async () => prs,
      prNow: async (n) => prs.find((p) => p.number === n)!,
      receipt: (n, head) => ({ dir: `/r/${n}`, head, host: 'minim5', focused: ['src/ops/incident-mode.test.ts'], rawDir: '/raw' }),
      olderReceiptHead: () => null,
      focused: () => ({ pass: 5, fail: 0 }),
      security: () => [],
      cellLink: (p) => (p.number === 49002 ? { id: 'HOTFIX-1', basis: 'title' } : null),
      land: async (p) => { landed.push(p.number); return { rc: 0, text: '' }; },
      post: () => {},
      record: () => {},
    });
    expect(landed).toEqual([49002]);
    expect(tickRes.decisions.find((d) => d.pr === 49001)).toMatchObject({ action: 'hold', cls: 'held' });
    expect(tickRes.decisions.find((d) => d.pr === 49001)?.why).toContain('incident freeze (inc-live-1');

    // 4. Rail desired pin & rail run refuse forward advance during incident unless emergency cell overrides; rollback stays open
    const railDir = join(root, 'rail');
    const sha1 = '1'.repeat(40);
    const sha2 = '2'.repeat(40);
    // Close briefly to seed an initial desired SHA and backup, then reopen for freeze checks
    closeIncident({ stateRoot: root, closedBy: 'TC', rootCause: 'seed setup' });
    expect(pinDesiredSha({ railDir, sha: sha1, by: 'OP', stateRoot: root }).ok).toBe(true);
    expect(pinDesiredSha({ railDir, sha: sha2, by: 'OP', stateRoot: root }).ok).toBe(true);
    openIncident({ stateRoot: root, policy, incidentId: 'inc-live-2', openedBy: 'OP', commander: 'TC', summary: 'freeze rail check', emergencyCells: ['HOTFIX-1'] });

    const frozenPinRc = railDesiredPin('3'.repeat(40), { dir: railDir, by: 'OP' }, { stateRoot: root, out: () => {}, err: (l) => err.push(l) });
    expect(frozenPinRc).toBe(78);
    expect(err.at(-1)).toContain('incident-frozen');

    const frozenRunRc = await railLedgerRun(['echo', 'hi'], { stateRoot: root, out: () => {}, err: (l) => err.push(l), spawn: () => 0 });
    expect(frozenRunRc).toBe(78);

    const emergencyPinRc = railDesiredPin('3'.repeat(40), { dir: railDir, by: 'TC', cell: 'HOTFIX-1' }, { stateRoot: root, out: () => {}, err: (l) => err.push(l) });
    expect(emergencyPinRc).toBe(0);

    // Emergency rollback remains unblocked during incident
    const rb = rollbackDesiredSha({ railDir, by: 'TC' });
    expect(rb.ok).toBe(true);

    // 5. MsgStore suppresses seat wake bells for routine info mail during incident while keeping alert/decision/crown immediate
    const dbPath = join(root, 'msg', 'messages.db');
    const store = new MsgStore(dbPath, { incidentStateRoot: root, incidentPolicy: policy });
    try {
      const infoMail = store.post({ from: 'DSP', to: 'TC', kind: 'info', body: 'routine status ping' });
      expect(readSeatBell(seatBellPath(dbPath, 'TC'))).toBeNull();
      expect(store.getMessage(infoMail.id)?.body).toBe('routine status ping');

      const alertMail = store.post({ from: 'OP', to: 'TC', kind: 'alert', priority: 2, body: 'urgent incident action' });
      expect(readSeatBell(seatBellPath(dbPath, 'TC'))?.lastMsgId).toBe(alertMail.id);

      const broadcastInfo = store.post({ from: 'DSP', to: 'ALL', kind: 'info', body: 'routine broadcast' });
      expect(readSeatBell(seatBellPath(dbPath, ALL_SEAT_BELL))).toBeNull();
      expect(store.getMessage(broadcastInfo.id)?.body).toBe('routine broadcast');

      const crownMail = store.post({ from: 'OP', to: 'ALL', kind: 'info', crownDirective: 'CD-99', body: 'crown override' });
      expect(readSeatBell(seatBellPath(dbPath, ALL_SEAT_BELL))?.lastMsgId).toBe(crownMail.id);
    } finally {
      store.close();
    }

    nowMs += 60_000;
    await prog.parseAsync(['node', 'eln', 'incident', 'report', '--by', 'TC', '--status', 'reverted culprit', '--next', 'close', '--eta', '1m']);
    expect(process.exitCode).toBe(0);
    await prog.parseAsync(['node', 'eln', 'incident', 'close', '--by', 'TC', '--root-cause', 'smoke timeout regression']);
    expect(process.exitCode).toBe(0);
    expect(stewardDeps.priorityOrder?.()).toEqual(['NORMAL-1', 'HOTFIX-2', 'NORMAL-2']);
  });

  test('closes bypass vectors: --dir outside stateRoot, lockHeld pinDesiredSha, Commander rail run --cell, and mixed kind/intent bells', async () => {
    const root = mkdtempSync(join(tmpdir(), 'incident-bypass-'));
    const externalRailDir = mkdtempSync(join(tmpdir(), 'incident-ext-rail-'));
    dirs.push(root, externalRailDir);
    const policy = loadIncidentModePolicy(POLICY_PATH);
    openIncident({ stateRoot: root, policy, incidentId: 'inc-bypass-1', openedBy: 'OP', commander: 'TC', summary: 'freeze check', emergencyCells: ['HOTFIX-1'] });

    const prevStateDir = process.env.ELANOUS_STATE_DIR;
    const prevActor = process.env.ELANOUS_ACTOR;
    const prevWhy = process.env.ELANOUS_WHY;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_ACTOR = 'TC';
    process.env.ELANOUS_WHY = 'emergency-repair-test';
    try {
      // 1. railDesiredPin with --dir pointing outside live stateRoot must still check live stateRoot and refuse (rc=78)
      const errOut: string[] = [];
      const extDirPinRc = railDesiredPin('4'.repeat(40), { dir: externalRailDir, by: 'OP' }, { out: () => {}, err: (l) => errOut.push(l) });
      expect(extDirPinRc).toBe(78);
      expect(errOut.at(-1)).toContain('incident-frozen');

      // 2. Real Commander `rail run` registers `--cell` and enforces incident freeze through Commander parsing
      const cliProg = new Command();
      cliProg.exitOverride();
      registerRailLedgerCommand(cliProg);
      const railRunCmd = cliProg.commands.find((c) => c.name() === 'rail')?.commands.find((c) => c.name() === 'run');
      expect(railRunCmd?.options.some((o) => o.long === '--cell')).toBe(true);

      process.exitCode = 0;
      await cliProg.parseAsync(['node', 'eln', 'rail', 'run', '--', 'true']);
      expect(process.exitCode).toBe(78);

      process.exitCode = 0;
      await cliProg.parseAsync(['node', 'eln', 'rail', 'run', '--cell', 'HOTFIX-1', '--', 'true']);
      expect(process.exitCode).toBe(0);

      // 3. `railLedgerRun` accepts opts.cell override while refusing without it
      expect(await railLedgerRun(['echo', 'ok'], { stateRoot: root, spawn: () => 0, out: () => {}, err: () => {} })).toBe(78);
      expect(await railLedgerRun(['echo', 'ok'], { stateRoot: root, spawn: () => 0, out: () => {}, err: () => {} }, { cell: 'HOTFIX-1' })).toBe(0);

      // 3b. Direct pinDesiredSha and dispatchPinnedRail omitting stateRoot with external railDir still check liveStateRoot (never dirname(railDir))
      const directPinOmitStateRoot = pinDesiredSha({ railDir: externalRailDir, sha: '6'.repeat(40), by: 'OP' });
      expect(directPinOmitStateRoot.ok).toBe(false);
      if (!directPinOmitStateRoot.ok) expect(directPinOmitStateRoot.reason).toContain('incident-frozen');

      const directDispatchOmitStateRoot = await dispatchPinnedRail({
        railDir: externalRailDir,
        targetSha: '6'.repeat(40),
        by: 'OP',
        hosts: ['local'],
        installHost: () => ({ ok: true, installedSha: '6'.repeat(40) }),
      });
      expect(directDispatchOmitStateRoot.ok).toBe(false);
      expect(directDispatchOmitStateRoot.reason).toContain('incident-frozen');
    } finally {
      if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevStateDir;
      if (prevActor === undefined) delete process.env.ELANOUS_ACTOR;
      else process.env.ELANOUS_ACTOR = prevActor;
      if (prevWhy === undefined) delete process.env.ELANOUS_WHY;
      else process.env.ELANOUS_WHY = prevWhy;
    }

    // 4. pinDesiredSha with lockHeld: true still enforces active incident rail freeze unless emergencyRepairCell matches
    const lockedPinBlocked = pinDesiredSha({ railDir: externalRailDir, stateRoot: root, sha: '5'.repeat(40), by: 'OP', lockHeld: true });
    expect(lockedPinBlocked.ok).toBe(false);
    if (!lockedPinBlocked.ok) expect(lockedPinBlocked.reason).toContain('incident-frozen');

    const lockedPinAllowed = pinDesiredSha({ railDir: externalRailDir, stateRoot: root, sha: '5'.repeat(40), by: 'TC', lockHeld: true, emergencyRepairCell: 'HOTFIX-1' });
    expect(lockedPinAllowed.ok).toBe(true);

    // 5. MsgStore rings immediate bell when EITHER kind OR intent is urgent (e.g. kind='info' with intent='alert' or 'decision')
    const dbPath = join(root, 'msg', 'messages.db');
    const store = new MsgStore(dbPath, { incidentStateRoot: root, incidentPolicy: policy });
    try {
      const alertIntentMail = store.post({ from: 'OP', to: 'TC', kind: 'info', intent: 'alert', body: 'alert via intent' });
      expect(readSeatBell(seatBellPath(dbPath, 'TC'))?.lastMsgId).toBe(alertIntentMail.id);

      const decisionIntentMail = store.post({ from: 'OP', to: 'DSP', kind: 'info', intent: 'decision', body: 'decision via intent' });
      expect(readSeatBell(seatBellPath(dbPath, 'DSP'))?.lastMsgId).toBe(decisionIntentMail.id);
    } finally {
      store.close();
    }
  });
});
