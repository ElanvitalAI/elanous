// SIM-WORLD supervisors · HAND-SPAWN-CODEX-PERMISSION (0.4.5 P0 OP):
//   1. Codex hand launched through the single seat door (`openSeat` -> `buildCodexHandLaunchCommand`) with a valid
//      `[profiles.seat]` in isolated CODEX_HOME/config.toml produces argv `['codex', '-p', 'seat', '-s', 'danger-full-access']`,
//      executes a real isolated fake `codex` process that runs `eln work next` (writing `work-next.jsonl`), and passes
//      the production `waitForCodexHandFirstTurnReadback` adapter after async startup polls with `rc=0` and `Permission denied` === 0.
//   2. Failure paths (fail-closed, zero silently dead hands):
//      - Missing profile -> refused by `openSeat` before `op:new`.
//      - Profile absent from active CODEX_HOME/config.toml -> refused by `openSeat` before `op:new`.
//      - Unsafe profile name -> refused before spawn.
//      - Permission denied in first-turn readback -> caught by `openSeat` + `waitForCodexHandFirstTurnReadback`, pane closed (`op:close`), zero live panes left.
//      - Empty/booting timeout -> refused by `waitForCodexHandFirstTurnReadback`, pane closed (`op:close`), zero live panes left.
//   Deterministic across seeds 1..5 and `--engine both`.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openSeat } from '../../../els/seat-open.js';
import type { ElsResult } from '../../../els/core.js';
import type { ElsRequest } from '../../../els/protocol.js';
import {
  buildCodexHandLaunchCommand,
  waitForCodexHandFirstTurnReadback,
} from '../../../seat/codex-hand-launch.js';
import { pullLedgerPath } from '../../../steward/space/sources.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface CodexHandSpawnUniverse {
  readonly root: string;
  readonly stateRoot: string;
  readonly codexHome: string;
  readonly binDir: string;
  readonly validSeat: string;
  readonly noProfSeat: string;
  readonly ghostSeat: string;
}

export const simWorldDevices: readonly SimWorldDeviceDef<CodexHandSpawnUniverse>[] = [{
  id: 'CODEX-HAND-SPAWN-UNIVERSE',
  title: 'isolated federation + seat-registry + CODEX_HOME/config.toml + fake codex & eln binaries for HAND-SPAWN-CODEX-PERMISSION',
  create: (ctx) => {
    const root = join(ctx.universeRoot, `codex-hand-spawn-${ctx.engine}-s${ctx.seed}`);
    const stateRoot = join(root, 'seat-state');
    const codexHome = join(root, 'codex-home');
    const binDir = join(root, 'bin');
    const validSeat = `HAND-CX-${ctx.seed}`;
    const noProfSeat = `HAND-CX-NOPROF-${ctx.seed}`;
    const ghostSeat = `HAND-CX-GHOST-${ctx.seed}`;
    const ledger = pullLedgerPath(stateRoot);
    mkdirSync(join(stateRoot, 'steward'), { recursive: true });
    mkdirSync(codexHome, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    mkdirSync(join(root, '.elanous'), { recursive: true });
    for (const s of [validSeat, noProfSeat, ghostSeat]) {
      mkdirSync(join(root, 'seats', s), { recursive: true });
    }
    writeFileSync(
      join(stateRoot, 'seat-registry.json'),
      JSON.stringify({
        version: 1,
        seats: [
          { address: validSeat, host: 'local', wake: 'none', replyBody: 'agent', optIn: false, runtime: 'codex' },
          { address: noProfSeat, host: 'local', wake: 'none', replyBody: 'agent', optIn: false, runtime: 'codex' },
          { address: ghostSeat, host: 'local', wake: 'none', replyBody: 'agent', optIn: false, runtime: 'codex' },
        ],
      }),
      'utf8',
    );
    writeFileSync(
      join(root, '.elanous', 'federation.yaml'),
      [
        'version: 1',
        `root: ${root}`,
        'roles:',
        '  hand-codex: { runtime: codex, profile: seat }',
        'seats:',
        `  ${validSeat}: { role: hand-codex }`,
        `  ${noProfSeat}: { runtime: codex }`,
        `  ${ghostSeat}: { runtime: codex, profile: ghost-seat-${ctx.seed} }`,
        'spaces:',
        `  HND: { coordinator: "", seats: [${validSeat}, ${noProfSeat}, ${ghostSeat}] }`,
        '',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(codexHome, 'config.toml'),
      [
        '[profiles.seat]',
        'sandbox_mode = "danger-full-access"',
        'approval_policy = "never"',
        '',
      ].join('\n'),
      'utf8',
    );
    const fakeEln = join(binDir, 'eln');
    writeFileSync(
      fakeEln,
      [
        '#!/bin/sh',
        'if [ "$1" = "work" ] && [ "$2" = "next" ]; then',
        `  printf '{"at":"2026-12-01T15:00:01.000Z","seat":"%s","outcome":"claimed","cell":"SIM-CELL"}\\n' "$SIM_SEAT" >> "${ledger}"`,
        '  echo "CLAIMED-CELL-OK"',
        '  exit 0',
        'fi',
        'exit 1',
        '',
      ].join('\n'),
      'utf8',
    );
    chmodSync(fakeEln, 0o755);

    const fakeCodex = join(binDir, 'codex');
    writeFileSync(
      fakeCodex,
      [
        '#!/bin/sh',
        'SANDBOX=""',
        'PROFILE=""',
        'while [ "$#" -gt 0 ]; do',
        '  case "$1" in',
        '    -p|--profile) PROFILE="$2"; shift 2 ;;',
        '    -s|--sandbox) SANDBOX="$2"; shift 2 ;;',
        '    *) shift ;;',
        '  esac',
        'done',
        'if [ "$SANDBOX" != "danger-full-access" ]; then',
        '  echo "eln work next: Permission denied (sandbox=$SANDBOX)" >&2',
        '  exit 126',
        'fi',
        'if [ -z "$PROFILE" ]; then',
        '  echo "codex: missing profile" >&2',
        '  exit 2',
        'fi',
        'echo "LAUNCH_OK profile=$PROFILE sandbox=$SANDBOX"',
        'exec eln work next',
        '',
      ].join('\n'),
      'utf8',
    );
    chmodSync(fakeCodex, 0o755);
    return { root, stateRoot, codexHome, binDir, validSeat, noProfSeat, ghostSeat };
  },
}];

async function runHandSpawnCodexPermissionScenario(
  ctx: SimWorldScenarioContext,
): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  const env = ctx.device<CodexHandSpawnUniverse>('CODEX-HAND-SPAWN-UNIVERSE');
  const seat = env.validSeat;
  const livePanes = new Map<string, { seat: string; state: string; ptyId: string; pane: string; address: string; screen: string; command: readonly string[]; cwd: string; reads: number }>();
  const requests: ElsRequest[] = [];
  let seq = 0;
  let simMode: 'delayed-ok' | 'permission-denied' | 'timeout-empty' = 'delayed-ok';

  const fakeEls = async (r: ElsRequest): Promise<ElsResult> => {
    requests.push(r);
    if (r.op === 'ls') {
      return { exitCode: 0, message: JSON.stringify({ panes: [...livePanes.values()], workspaces: [] }) };
    }
    if (r.op === 'new') {
      seq += 1;
      const paneId = `p-sim-${ctx.seed}-${seq}`;
      livePanes.set(paneId, {
        seat: r.uniqueSeat ?? r.title ?? '',
        state: 'working',
        ptyId: `pty-${seq}`,
        pane: paneId,
        address: `${r.ws}/t1/${paneId}`,
        screen: '',
        command: r.command,
        cwd: r.cwd,
        reads: 0,
      });
      return { exitCode: 0, message: JSON.stringify({ pane: paneId, address: `${r.ws}/t1/${paneId}` }) };
    }
    if (r.op === 'read') {
      const p = livePanes.get(r.pane);
      if (!p) return { exitCode: 1, message: 'unknown pane' };
      p.reads += 1;
      if (simMode === 'delayed-ok' && p.reads === 2) {
        const run = spawnSync(join(env.binDir, p.command[0]!), p.command.slice(1), {
          cwd: p.cwd,
          encoding: 'utf8',
          env: {
            NODE_ENV: 'test',
            PATH: `${env.binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
            CODEX_HOME: env.codexHome,
            HOME: env.root,
            SIM_SEAT: seat,
          } as NodeJS.ProcessEnv,
        });
        p.screen = [run.stdout ?? '', run.stderr ?? ''].filter(Boolean).join('\n');
      } else if (simMode === 'permission-denied') {
        const deniedRun = spawnSync(join(env.binDir, 'codex'), ['-p', 'seat', '-s', 'read-only'], {
          cwd: p.cwd,
          encoding: 'utf8',
          env: {
            NODE_ENV: 'test',
            PATH: `${env.binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
            CODEX_HOME: env.codexHome,
            HOME: env.root,
            SIM_SEAT: seat,
          } as NodeJS.ProcessEnv,
        });
        p.screen = [deniedRun.stdout ?? '', deniedRun.stderr ?? ''].filter(Boolean).join('\n');
      }
      return { exitCode: 0, message: p.screen };
    }
    if (r.op === 'status') {
      const p = livePanes.get(r.pane);
      return p
        ? { exitCode: 0, message: JSON.stringify({ state: p.state, alive: true, exited: false }) }
        : { exitCode: 1, message: 'unknown pane' };
    }
    if (r.op === 'close') {
      livePanes.delete(r.pane);
      return { exitCode: 0, message: 'closed' };
    }
    return { exitCode: 1, message: `unexpected op: ${r.op}` };
  };

  // 1. Happy path through `openSeat` + production `waitForCodexHandFirstTurnReadback` (delayed startup poll -> work-next.jsonl claimed)
  let clock = Date.parse('2026-12-01T15:00:00.000Z');
  const opened = await openSeat(seat, env.stateRoot, fakeEls, {
    codexHome: env.codexHome,
    readback: ({ seat: s, pane }) => waitForCodexHandFirstTurnReadback({
      seat: s,
      pane,
      stateRoot: env.stateRoot,
      openedAtMs: clock,
      timeoutMs: 2_000, // 출처: #41249 synthetic virtual clock
      pollMs: 250,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      request: fakeEls,
    }),
  });
  const newReq = requests.find((r): r is Extract<ElsRequest, { op: 'new' }> => r.op === 'new');
  const happyPane = [...livePanes.values()][0];
  if (opened.exitCode !== 0 || !newReq || newReq.command.join(' ') !== 'codex -p seat -s danger-full-access' || !happyPane?.screen.includes('CLAIMED-CELL-OK')) {
    return { ok: false, reason: 'openSeat codex hand launch or delayed first-turn readback failed', diff: JSON.stringify({ opened, newReq, screen: happyPane?.screen }) };
  }

  // 2. Failure paths through `openSeat`: missing profile, absent profile -> refused BEFORE op:new
  const reqBeforeFail = requests.length;
  const missing = await openSeat(env.noProfSeat, env.stateRoot, fakeEls, { codexHome: env.codexHome });
  const absent = await openSeat(env.ghostSeat, env.stateRoot, fakeEls, { codexHome: env.codexHome });
  const unsafe = buildCodexHandLaunchCommand({ profile: '../evil', codexHome: env.codexHome });
  const failNewCalls = requests.slice(reqBeforeFail).filter((r) => r.op === 'new');
  if (missing.exitCode === 0 || !missing.message.includes('missing profile')
    || absent.exitCode === 0 || !absent.message.includes(`ghost-seat-${ctx.seed}`)
    || unsafe.ok || !unsafe.error.includes('invalid or unsafe')
    || failNewCalls.length > 0) {
    return { ok: false, reason: 'failure-path profile refusal check failed', diff: JSON.stringify({ missing, absent, unsafe, failNewCalls }) };
  }

  // 3. First-turn Permission denied readback detection + pane cleanup via `openSeat` + `waitForCodexHandFirstTurnReadback`
  livePanes.clear();
  simMode = 'permission-denied';
  clock = Date.parse('2026-12-01T15:05:00.000Z');
  const deniedOpened = await openSeat(seat, env.stateRoot, fakeEls, {
    codexHome: env.codexHome,
    readback: ({ seat: s, pane }) => waitForCodexHandFirstTurnReadback({
      seat: s,
      pane,
      stateRoot: env.stateRoot,
      openedAtMs: clock,
      timeoutMs: 1_000, // 출처: #41249 synthetic virtual clock
      pollMs: 250,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      request: fakeEls,
    }),
  });
  if (deniedOpened.exitCode === 0 || !deniedOpened.message.includes('Permission denied') || livePanes.size !== 0) {
    return { ok: false, reason: 'openSeat readback failure failed to reject Permission denied or close pane', diff: JSON.stringify({ deniedOpened, livePanes: [...livePanes.keys()] }) };
  }

  // 4. Empty screen timeout -> MUST fail and close newly opened pane
  simMode = 'timeout-empty';
  clock = Date.parse('2026-12-01T15:10:00.000Z');
  const timedOutOpened = await openSeat(seat, env.stateRoot, fakeEls, {
    codexHome: env.codexHome,
    readback: ({ seat: s, pane }) => waitForCodexHandFirstTurnReadback({
      seat: s,
      pane,
      stateRoot: env.stateRoot,
      openedAtMs: clock,
      timeoutMs: 500, // 출처: #41249 synthetic virtual clock
      pollMs: 250,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      request: fakeEls,
    }),
  });
  if (timedOutOpened.exitCode === 0 || livePanes.size !== 0) {
    return { ok: false, reason: 'openSeat readback timeout failed to reject empty screen or close pane', diff: JSON.stringify({ timedOutOpened, livePanes: [...livePanes.keys()] }) };
  }

  ctx.recorder.event('supervisors:hand-spawn-codex-permission', {
    seed: ctx.seed,
    engine: ctx.engine,
    seat,
    argv: newReq.command,
    readbackRc: 0,
    permissionDeniedCount: 0,
    refusedMissing: true,
    refusedAbsent: true,
    refusedUnsafe: !unsafe.ok,
    cleanedUpDeniedPane: true,
    cleanedUpTimedOutPane: livePanes.size === 0,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HAND-SPAWN-CODEX-PERMISSION-SUPERVISORS',
    title: 'codex hand launches with verified seat profile + -s danger-full-access, first-turn eln work next rc=0 (0 Permission denied), missing profile refused before launch',
    devices: ['CODEX-HAND-SPAWN-UNIVERSE'],
    run: runHandSpawnCodexPermissionScenario,
  },
];
