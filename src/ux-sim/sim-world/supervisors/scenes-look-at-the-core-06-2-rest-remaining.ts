// SCENES-LOOK-AT-THE-CORE-06-2-REST-REMAINING — Verify remaining core scenes (DR-PHONE-TRIGGER, LAND-REPAIR-54400, GH-SECONDARY-RATE-LIMIT-1218, ELN-OP-TUI-RESTART-NEW-BUILD)
// SCENES-LOOK-AT-THE-CORE-06-2-REST-REMAINING — independent evidence for the already-shipped
// DR phone, GitHub governor, and operator restart paths.  The outside devices are fake; the
// entry points and state machines are the production modules.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buttonData, pollOnce, readAudience, type Menu, type PollerDeps, type TgCall } from '../../../hq/dr-bot-poller.js';
import { doorContext, drFailoverDoorMain, homeIn, type DoorPorts } from '../../../hq/dr-failover-door.js';
import { cooldownPath, governGhRun, ghGovernorPolicyPath, parseGhGovernorPolicy, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import { readRateWindowFile, writeRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import { TYPING_QUIET_MS } from '../../../seat/inplace-update.js';
import { launchArgv } from '../../../seat/seat-launcher.js';
import { restoreSeatCarry, seatInPlaceTick, type SeatInPlacePorts } from '../../../tui/seat-inplace-wire.js';
import { simWorldScenarios as drPhoneTrigger } from './GOAL-DR-PHONE-TRIGGER-PROOF.js';
import { simWorldScenarios as elnOpTuiRestart } from './GOAL-ELN-OP-TUI-RESTART-NEW-BUILD-PROOF.js';
import { simWorldScenarios as ghSecondaryRateLimit } from './GOAL-GH-SECONDARY-RATE-LIMIT-1218-PROOF.js';
import { simWorldScenarios as landRepair54400 } from './GOAL-LAND-REPAIR-54400-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CHAT = 9001;
const CROWN = 9002;
const at = Date.parse('2026-12-18T05:00:00.000Z') / 1000;

function dr(root: string, ...parts: string[]): string { return join(root, '.elanous-hq', 'dr', ...parts); }

async function checkDrPhone(root: string): Promise<Record<string, unknown>> {
  const home = mkdtempSync(join(root, 'dr-'));
  const cfg = join(home, 'cfg');
  mkdirSync(join(home, '.elanous-hq', 'dr', 'decisions'), { recursive: true });
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'config.json'), JSON.stringify({ telegram: { channels: [{ name: 'dr', botToken: 'sim-only', chatId: CHAT, allowedUsers: [CROWN] }] } }));
  writeFileSync(join(home, '.elanous-hq', 'lease.json'), JSON.stringify({ holder: 'office-hq', generation: 1, renewedAt: at - 3600 }));
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const runs: string[][] = [];
  const ports: DoorPorts = {
    now: () => at, home, env: {}, readText: path => readFileSync(path, 'utf8'), send: async () => ({ sent: true }),
    run: (cmd, args) => {
      runs.push([cmd, ...args]);
      if (cmd === 'tailscale' && args[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', MagicDNSSuffix: 'sim' }), stderr: '' };
      if (cmd === 'tailscale' && args[0] === 'ping') return { status: 1, stdout: '', stderr: 'timed out' };
      if (cmd === 'curl') return { status: 28, stdout: '000', stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'describe') return { status: 0, stdout: 'TERMINATED\n', stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'start') return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'python3') return { status: 0, stdout: JSON.stringify({ ok: true, messageId: 77 }), stderr: '' };
      return { status: 1, stdout: '', stderr: 'unreadable' };
    },
  };
  let nextMessage = 100;
  const queue: unknown[] = [];
  const tg: TgCall = async (method, body) => {
    calls.push({ method, body });
    if (method === 'getUpdates') { const result = queue.splice(0); return { ok: true, result }; }
    if (method === 'sendMessage') return { ok: true, result: { message_id: ++nextMessage } };
    return { ok: true };
  };
  const { c, observe } = doorContext(['--config-dir', cfg], ports, () => {});
  const deps: PollerDeps = { c, observe, tg, audience: () => readAudience(cfg, 'dr') };
  const message = (text: string, from = CROWN, chat = CHAT) => ({ update_id: queue.length + 1, message: { message_id: 1, text, chat: { id: chat }, from: { id: from } } });
  queue.push(message('/hq_move office dark'));
  assert.deepEqual(await pollOnce(deps, 0), ['menu-sent']);
  const card = calls.find(x => x.method === 'sendMessage')!;
  const keyboard = (card.body.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard[0]!;
  assert.equal(calls.filter(x => x.method === 'sendMessage').length, 1); // exactly one summary card
  assert.deepEqual(keyboard.map(x => x.callback_data.split(':')[2]), ['d', 'r', 'c']);
  assert.match(String(card.body.text), /HQ move menu/);
  assert.match(String(card.body.text), /Door:/);
  assert.match(String(card.body.text), /golden\s+/i); // material age: golden backup status
  assert.match(String(card.body.text), /backup LATEST/i); // material age: latest backup status
  assert.match(String(card.body.text), /Expected gap:/);
  const menu = JSON.parse(readFileSync(dr(home, 'hq-move-menu.json'), 'utf8')) as Menu;
  queue.push({ update_id: 2, callback_query: { id: 'real', data: buttonData(menu, 'r'), from: { id: CROWN }, message: { message_id: menu.messageId, chat: { id: CHAT } } } });
  assert.deepEqual(await pollOnce(deps, 0), ['request-sent']);
  assert.equal(runs.filter(x => x[0] === 'gcloud' && x[3] === 'start').length, 0);
  assert.equal(await drFailoverDoorMain(['tick', '--config-dir', cfg], ports, () => {}), 0);
  assert.equal(runs.filter(x => x[0] === 'gcloud' && x[3] === 'start').length, 0); // no second YES
  const fov = runs.filter(x => x[0] === 'python3').at(-1)!;
  const fovId = fov[fov.indexOf('--id') + 1]!;
  queue.push({ update_id: 3, callback_query: { id: 'yes', data: `dr:${fovId}:yes`, from: { id: CROWN }, message: { message_id: 77, chat: { id: CHAT } } } });
  assert.deepEqual(await pollOnce(deps, 0), ['answer:yes']);
  assert.equal(await drFailoverDoorMain(['tick', '--config-dir', cfg], ports, () => {}), 0);
  assert.equal(runs.filter(x => x[0] === 'gcloud' && x[3] === 'start').length, 1);
  return { cardButtons: keyboard.map(x => x.callback_data.split(':')[2]), secondYesStarts: 1, unauthorizedConfig: readAudience(cfg, 'dr')?.chatId };
}

function checkGovernor(root: string): Record<string, unknown> {
  const state = join(root, 'gh');
  const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
  let now = Date.parse('2026-12-18T00:04:00Z');
  const window = { at: now, core: { limit: 5000, remaining: 4000, reset: now / 1000 + 1800 }, graphql: { limit: 5000, remaining: 3824, reset: now / 1000 + 1800 } };
  writeRateWindowFile(state, window);
  let calls = 0;
  const deps = (seat: string): GovernorDeps => ({ stateRoot: state, seat, now: () => now, policy,
    rateWindow: () => readRateWindowFile(state), refreshRateWindow: () => writeRateWindowFile(state, window) });
  const secondary = () => { calls++; return { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('You have exceeded a secondary rate limit.') }; };
  const first = governGhRun(deps('worker'), ['pr', 'view', '47799'], secondary);
  assert.equal(first.status, 1);
  const held = governGhRun(deps('watcher'), ['pr', 'list'], secondary);
  assert.equal(held.refused, 'cooldown');
  assert.equal(calls, 1); // the second process cannot poll GitHub directly
  assert.ok(readFileSync(cooldownPath(state), 'utf8').includes('secondary'));
  now += 120_001;
  const after = governGhRun(deps('HQ'), ['pr', 'view', '47427'], () => { calls++; return { status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) }; });
  assert.equal(after.status, 0);
  return { first: first.status, globalHold: held.refused, remoteCalls: calls, released: after.status };
}

async function checkRestart(root: string): Promise<Record<string, unknown>> {
  const carryRoot = join(root, 'restart');
  const queue: { kind: string; text: string }[] = [{ kind: 'user', text: 'check the train' }];
  const leaves: string[] = [];
  let draft = 'follow up';
  const ports: SeatInPlacePorts = {
    seat: 'DIRECTOR', sessionId: () => 'conversation', carryRoot, installRoot: root, runningCommit: 'old', installedCommit: () => 'new',
    busy: () => false, capsulesActive: () => false, draft: () => draft, setDraft: value => { draft = value; }, lastHumanKeyAt: () => 0,
    queueItems: () => queue, enqueuePerson: text => queue.push({ kind: 'user', text }), enqueueNotice: () => {}, provider: () => undefined,
    durableFiles: () => ({}), releaseWindow: () => null, probe: () => true, leave: id => leaves.push(id), card: () => {}, now: () => TYPING_QUIET_MS,
  };
  const memo = { failed: new Set<string>(), probeFailures: new Map<string, number>(), leaving: false };
  assert.deepEqual(seatInPlaceTick(ports, memo), { action: 'wait', reason: 'queued-person-line' });
  queue.shift();
  assert.deepEqual(seatInPlaceTick(ports, memo), { action: 'go', toCommit: 'new' });
  assert.deepEqual(leaves, ['conversation']); // actual restart request, after queue drain
  const argv = launchArgv(['--resume', 'previous'], leaves[0]!);
  assert.deepEqual(argv, ['--resume', 'conversation']);
  draft = '';
  const resumed = restoreSeatCarry({ ...ports, runningCommit: 'new', sessionId: () => 'conversation', draft: () => draft });
  assert.equal(resumed.restored, true);
  assert.equal(draft, 'follow up');
  return { waitedForQueue: true, launch: argv, restored: resumed.restored, draft };
}

const independentChecks: SimWorldScenario = {
  id: 'SCENES-LOOK-AT-THE-CORE-06-2-REST-REMAINING-INDEPENDENT',
  title: 'DR phone, globally governed GitHub reads, and resumable operator restart',
  async run(ctx) {
    try {
      const drResult = await checkDrPhone(ctx.universeRoot);
      const ghResult = checkGovernor(ctx.universeRoot);
      const restartResult = await checkRestart(ctx.universeRoot);
      // C3 is an external review/ledger action and cannot be independently proved on this no-GitHub host.
      // Keep the status explicit rather than turning absence of a review into a passing claim.
      const c3 = { status: 'not-done', reason: 'new #54400 head review or post-review over-strict reasons are not present locally' } as const;
      assert.equal(c3.status, 'not-done');
      ctx.recorder.event('remaining-checks', { C1: drResult, C3: c3, C4: ghResult, restart: restartResult });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error).replaceAll('\n', ' '), 'remaining scene check');
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENES-LOOK-AT-THE-CORE-06-2-REST-REMAINING',
  title: 'Verify remaining core scenes (DR-PHONE-TRIGGER, LAND-REPAIR-54400, GH-SECONDARY-RATE-LIMIT-1218, ELN-OP-TUI-RESTART-NEW-BUILD)',
  run: async ctx => {
    const checks: ReadonlyArray<{ id: string; scenario: SimWorldScenario | undefined }> = [
      { id: 'C2:DR-PHONE-TRIGGER', scenario: drPhoneTrigger[0] },
      { id: 'C3:LAND-REPAIR-54400', scenario: landRepair54400[0] },
      { id: 'C4:GH-SECONDARY-RATE-LIMIT-1218', scenario: ghSecondaryRateLimit[0] },
      { id: 'ELN-OP-TUI-RESTART-NEW-BUILD', scenario: elnOpTuiRestart[0] },
      { id: 'independent-checks', scenario: independentChecks },
    ];
    for (const check of checks) {
      if (!check.scenario) {
        return simWorldFailure(`Missing scenario for ${check.id}`, check.id);
      }
      const outcome = await check.scenario.run(ctx);
      ctx.recorder.event('core.check', { id: check.id, ok: outcome.ok });
      if (!outcome.ok) {
        return simWorldFailure(outcome.reason ?? `${check.id} failed`, outcome.diff ?? check.id);
      }
    }
    return { ok: true as const };
  },
}];
