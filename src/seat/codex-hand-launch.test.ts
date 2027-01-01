import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSeat, seatLaunchCommand } from '../els/seat-open.js';
import type { ElsResult } from '../els/core.js';
import type { ElsRequest } from '../els/server.js';
import { pullLedgerPath } from '../steward/space/sources.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import {
  buildCodexHandLaunchCommand,
  hasCodexProfileInToml,
  resolveCodexHome,
  verifyCodexHandFirstTurnReadback,
  waitForCodexHandFirstTurnReadback,
} from './codex-hand-launch.js';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('HAND-SPAWN-CODEX-PERMISSION · codex profile verification, permission argv & first-turn readback', () => {
  test('hasCodexProfileInToml parses real TOML structure (rejects comments, multiline strings, non-root tables, scalar values, and dotted path spoofing)', () => {
    const toml = [
      '# [profiles.commented]',
      'profiles.hand-inline = { sandbox_mode = "danger-full-access" }',
      'profiles.scalar-not-table = "nope"',
      'description = """',
      '[profiles.in-multiline]',
      'profiles.also-multiline = { sandbox_mode = "danger-full-access" }',
      '"""',
      '[profiles.seat]',
      'sandbox_mode = "danger-full-access"',
      '[profiles."hand-prod"]',
      'approval_policy = "never"',
      "[profiles.'hand-alt']",
      'sandbox_mode = "danger-full-access"',
      '[profiles.foo.bar]',
      'nested = true',
      '[profiles."dot.profile"]',
      'sandbox_mode = "danger-full-access"',
      '[other]',
      'profiles.seat-under-other = { sandbox_mode = "danger-full-access" }',
    ].join('\n');
    expect(hasCodexProfileInToml(toml, 'seat')).toBe(true);
    expect(hasCodexProfileInToml(toml, 'hand-prod')).toBe(true);
    expect(hasCodexProfileInToml(toml, 'hand-alt')).toBe(true);
    expect(hasCodexProfileInToml(toml, 'hand-inline')).toBe(true);
    expect(hasCodexProfileInToml(toml, 'foo')).toBe(true);
    expect(hasCodexProfileInToml(toml, 'dot.profile')).toBe(true);
    // Rejects spoofing / non-table / non-root / multiline / invalid TOML
    expect(hasCodexProfileInToml(toml, 'foo.bar')).toBe(false);
    expect(hasCodexProfileInToml(toml, 'in-multiline')).toBe(false);
    expect(hasCodexProfileInToml(toml, 'also-multiline')).toBe(false);
    expect(hasCodexProfileInToml(toml, 'seat-under-other')).toBe(false);
    expect(hasCodexProfileInToml(toml, 'scalar-not-table')).toBe(false);
    expect(hasCodexProfileInToml(toml, 'commented')).toBe(false);
    expect(hasCodexProfileInToml(toml, 'missing')).toBe(false);
    expect(hasCodexProfileInToml('[profiles.broken\n===', 'broken')).toBe(false);
  });

  test('resolveCodexHome + buildCodexHandLaunchCommand verify only the single active CODEX_HOME without falling back to ~/.codex', () => {
    const dir = makeTempDir('codex-prof-unit-');
    try {
      const fakeHome = join(dir, 'home');
      const defaultCodex = join(fakeHome, '.codex');
      const customCodex = join(dir, 'custom-codex');
      mkdirSync(defaultCodex, { recursive: true });
      mkdirSync(customCodex, { recursive: true });
      // ~/.codex HAS [profiles.seat], but custom CODEX_HOME does NOT
      writeFileSync(join(defaultCodex, 'config.toml'), '[profiles.seat]\nsandbox_mode = "danger-full-access"\n', 'utf8');
      writeFileSync(join(customCodex, 'config.toml'), '[profiles.other]\nsandbox_mode = "danger-full-access"\n', 'utf8');

      expect(resolveCodexHome({ CODEX_HOME: customCodex }, fakeHome)).toBe(customCodex);
      expect(resolveCodexHome({}, fakeHome)).toBe(defaultCodex);

      // Fail-closed: custom CODEX_HOME lacks `seat`, MUST refuse even though ~/.codex has `seat`
      const activeCustom = resolveCodexHome({ CODEX_HOME: customCodex }, fakeHome);
      expect(buildCodexHandLaunchCommand({ profile: 'seat', codexHome: activeCustom })).toMatchObject({ ok: false });

      // Refuses missing / unsafe / nonexistent profiles
      expect(buildCodexHandLaunchCommand({ codexHome: defaultCodex })).toMatchObject({ ok: false });
      expect(buildCodexHandLaunchCommand({ profile: 'nonexistent', codexHome: defaultCodex })).toMatchObject({ ok: false });
      expect(buildCodexHandLaunchCommand({ profile: '../escape', codexHome: defaultCodex })).toMatchObject({ ok: false });

      // Present in active config -> emits exact argv
      const ok = buildCodexHandLaunchCommand({ profile: 'seat', codexHome: defaultCodex });
      expect(ok).toMatchObject({
        ok: true,
        command: ['codex', '-p', 'seat', '-s', 'danger-full-access'],
        profile: 'seat',
        sandbox: 'danger-full-access',
        configPath: join(defaultCodex, 'config.toml'),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('waitForCodexHandFirstTurnReadback awaits real work-next.jsonl completion and refuses empty/booting timeout, exited pane, non-zero rc, and Permission denied', async () => {
    const root = makeTempDir('codex-readback-adapter-');
    try {
      const state = join(root, 'seat-state');
      const ledger = pullLedgerPath(state);
      mkdirSync(join(state, 'steward'), { recursive: true });

      // 1. Empty screen until timeout -> MUST FAIL (never misread op:read exitCode=0 as work next rc=0)
      let clock = 1_000;
      const timedOut = await waitForCodexHandFirstTurnReadback({
        seat: 'HAND-CX-1',
        pane: 'p-1',
        stateRoot: state,
        openedAtMs: clock,
        timeoutMs: 500, // 출처: #41249 synthetic virtual clock (2 ticks of 250ms)
        pollMs: 250,
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        request: async (r) => r.op === 'read'
          ? { exitCode: 0, message: '' }
          : { exitCode: 0, message: JSON.stringify({ state: 'working', alive: true, exited: false }) },
      });
      expect(timedOut.exitCode).toBeNull();
      expect(verifyCodexHandFirstTurnReadback({ seat: 'HAND-CX-1', ...timedOut })).toMatchObject({ ok: false, permissionDenied: false });

      // 2. Pane exits (even with pane exitCode=0) before work-next.jsonl records completion -> MUST FAIL
      clock = 2_000;
      const exitedEarlyZero = await waitForCodexHandFirstTurnReadback({
        seat: 'HAND-CX-1',
        pane: 'p-2',
        stateRoot: state,
        openedAtMs: clock,
        timeoutMs: 5_000, // 출처: #41249 synthetic virtual clock
        pollMs: 250,
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        request: async (r) => r.op === 'read'
          ? { exitCode: 0, message: 'booting...' }
          : { exitCode: 0, message: JSON.stringify({ state: 'exited', alive: false, exited: true, exitCode: 0 }) },
      });
      expect(exitedEarlyZero.exitCode).toBe(1);
      expect(exitedEarlyZero.stderr).toContain('exited before first-turn');
      expect(verifyCodexHandFirstTurnReadback({ seat: 'HAND-CX-1', ...exitedEarlyZero })).toMatchObject({ ok: false });

      // 3. Delayed work-next.jsonl claimed row after 2 empty polls -> succeeds with rc=0
      clock = 3_000;
      let reads = 0;
      const delayedOk = await waitForCodexHandFirstTurnReadback({
        seat: 'HAND-CX-1',
        pane: 'p-3',
        stateRoot: state,
        openedAtMs: clock,
        timeoutMs: 2_000, // 출처: #41249 synthetic virtual clock
        pollMs: 250,
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        request: async (r) => {
          if (r.op === 'read') {
            reads += 1;
            if (reads === 3) {
              writeFileSync(ledger, `${JSON.stringify({ at: new Date(clock).toISOString(), seat: 'HAND-CX-1', outcome: 'claimed', cell: 'CELL-1' })}\n`, 'utf8');
              return { exitCode: 0, message: 'CLAIMED-CELL-OK' };
            }
            return { exitCode: 0, message: '' };
          }
          return { exitCode: 0, message: JSON.stringify({ state: 'working', alive: true, exited: false }) };
        },
      });
      expect(reads).toBe(3);
      expect(verifyCodexHandFirstTurnReadback({ seat: 'HAND-CX-1', ...delayedOk })).toMatchObject({ ok: true, rc: 0, permissionDenied: false });

      // 4. work-next.jsonl records non-zero outcome (`empty` -> rc=3) -> fails with rc=3
      clock = 5_000;
      writeFileSync(ledger, `${JSON.stringify({ at: new Date(clock).toISOString(), seat: 'HAND-CX-1', outcome: 'empty' })}\n`, 'utf8');
      const nonZeroOutcome = await waitForCodexHandFirstTurnReadback({
        seat: 'HAND-CX-1',
        pane: 'p-4',
        stateRoot: state,
        openedAtMs: clock,
        timeoutMs: 1_000, // 출처: #41249 synthetic virtual clock
        pollMs: 250,
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        request: async (r) => r.op === 'read'
          ? { exitCode: 0, message: '일감 0' }
          : { exitCode: 0, message: JSON.stringify({ state: 'working', alive: true, exited: false }) },
      });
      expect(nonZeroOutcome.exitCode).toBe(3);
      expect(verifyCodexHandFirstTurnReadback({ seat: 'HAND-CX-1', ...nonZeroOutcome })).toMatchObject({ ok: false, rc: 3, permissionDenied: false });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('openSeat enforces profile+sandbox, closes failed panes, surfaces close failures, and refuses to mask unverified panes as existing:true on retry', async () => {
    const root = makeTempDir('codex-open-seat-');
    try {
      const state = join(root, 'seat-state');
      const codexHome = join(root, 'codex-home');
      const binDir = join(root, 'bin');
      const ledger = pullLedgerPath(state);
      mkdirSync(join(state, 'steward'), { recursive: true });
      mkdirSync(codexHome, { recursive: true });
      mkdirSync(binDir, { recursive: true });
      mkdirSync(join(root, '.elanous'), { recursive: true });
      mkdirSync(join(root, 'seats', 'HAND-CX-1'), { recursive: true });
      mkdirSync(join(root, 'seats', 'HAND-CX-NOPROF'), { recursive: true });
      mkdirSync(join(root, 'seats', 'HAND-CX-GHOST'), { recursive: true });

      writeFileSync(join(codexHome, 'config.toml'), '[profiles.seat]\nsandbox_mode = "danger-full-access"\n', 'utf8');
      writeFileSync(
        join(state, 'seat-registry.json'),
        JSON.stringify({
          version: 1,
          seats: [
            { address: 'HAND-CX-1', host: 'local', wake: 'none', replyBody: 'agent', optIn: false, runtime: 'codex' },
            { address: 'HAND-CX-NOPROF', host: 'local', wake: 'none', replyBody: 'agent', optIn: false, runtime: 'codex' },
            { address: 'HAND-CX-GHOST', host: 'local', wake: 'none', replyBody: 'agent', optIn: false, runtime: 'codex' },
          ],
        }),
      );
      writeFileSync(
        join(root, '.elanous', 'federation.yaml'),
        [
          'version: 1',
          `root: ${root}`,
          'roles:',
          '  hand-codex: { runtime: codex, profile: seat }',
          'seats:',
          '  HAND-CX-1: { role: hand-codex }',
          '  HAND-CX-NOPROF: { runtime: codex }',
          '  HAND-CX-GHOST: { runtime: codex, profile: missing-profile }',
          'spaces:',
          '  HND: { coordinator: "", seats: [HAND-CX-1, HAND-CX-NOPROF, HAND-CX-GHOST] }',
          '',
        ].join('\n'),
        'utf8',
      );

      // Isolated fake codex & eln binaries that write a real work-next.jsonl claimed row on success
      const fakeEln = join(binDir, 'eln');
      writeFileSync(
        fakeEln,
        `#!/bin/sh\necho '{"at":"2026-12-01T15:00:00.000Z","seat":"HAND-CX-1","outcome":"claimed","cell":"C1"}' >> "${ledger}"\necho "WORK_NEXT_OK"\nexit 0\n`,
        'utf8',
      );
      chmodSync(fakeEln, 0o755);
      const fakeCodex = join(binDir, 'codex');
      writeFileSync(
        fakeCodex,
        '#!/bin/sh\ncase "$*" in *"-p seat"*danger-full-access*) exec eln work next ;; *) echo "Permission denied" >&2; exit 126 ;; esac\n',
        'utf8',
      );
      chmodSync(fakeCodex, 0o755);

      // 1. Valid codex hand opens with exact argv and passes real waitForCodexHandFirstTurnReadback
      const livePanes = new Map<string, { seat: string; state: string; ptyId: string; pane: string; address: string; screen: string }>();
      const reqs: ElsRequest[] = [];
      let nextIdx = 0;
      let closeMode: 'ok' | 'rc1' | 'throw' = 'ok';
      const fakeEls = async (r: ElsRequest): Promise<ElsResult> => {
        reqs.push(r);
        if (r.op === 'ls') {
          return { exitCode: 0, message: JSON.stringify({ panes: [...livePanes.values()], workspaces: [] }) };
        }
        if (r.op === 'new') {
          nextIdx += 1;
          const paneId = `p-cx-${nextIdx}`;
          const run = spawnSync(join(binDir, r.command[0]!), r.command.slice(1), {
            cwd: r.cwd,
            encoding: 'utf8',
            env: { NODE_ENV: 'test', PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`, CODEX_HOME: codexHome } as NodeJS.ProcessEnv,
          });
          const screen = [run.stdout ?? '', run.stderr ?? ''].filter(Boolean).join('\n');
          livePanes.set(paneId, { seat: r.uniqueSeat ?? r.title ?? '', state: 'working', ptyId: `pty-${nextIdx}`, pane: paneId, address: `${r.ws}/t1/${paneId}`, screen });
          return { exitCode: 0, message: JSON.stringify({ pane: paneId, address: `${r.ws}/t1/${paneId}` }) };
        }
        if (r.op === 'read') {
          const p = livePanes.get(r.pane);
          return p ? { exitCode: 0, message: p.screen } : { exitCode: 1, message: 'unknown pane' };
        }
        if (r.op === 'status') {
          const p = livePanes.get(r.pane);
          return p
            ? { exitCode: 0, message: JSON.stringify({ state: p.state, alive: true, exited: false }) }
            : { exitCode: 1, message: 'unknown pane' };
        }
        if (r.op === 'close') {
          if (closeMode === 'rc1') return { exitCode: 1, message: 'close refused by server' };
          if (closeMode === 'throw') throw new Error('close socket reset');
          livePanes.delete(r.pane);
          return { exitCode: 0, message: 'closed' };
        }
        return { exitCode: 1, message: `unexpected op: ${r.op}` };
      };

      let clock = Date.parse('2026-12-01T15:00:00.000Z');
      const opened = await openSeat('HAND-CX-1', state, fakeEls, {
        codexHome,
        readback: ({ seat, pane }) => waitForCodexHandFirstTurnReadback({
          seat,
          pane,
          stateRoot: state,
          openedAtMs: clock,
          timeoutMs: 500, // 출처: #41249 synthetic virtual clock
          pollMs: 100,
          now: () => clock,
          sleep: async (ms) => { clock += ms; },
          request: fakeEls,
        }),
      });
      expect(opened.exitCode).toBe(0);
      expect(reqs.find((r) => r.op === 'new')).toMatchObject({
        op: 'new',
        ws: 'HND',
        title: 'HAND-CX-1',
        command: ['codex', '-p', 'seat', '-s', 'danger-full-access'],
        uniqueSeat: 'HAND-CX-1',
      });
      expect(JSON.parse(opened.message)).toMatchObject({ pane: 'p-cx-1', readback: { rc: 0, permissionDenied: false } });

      // Existing healthy codex pane is preserved untouched (NOT closed) even when readback is supplied
      const existingCheck = await openSeat('HAND-CX-1', state, fakeEls, {
        codexHome,
        readback: async () => { throw new Error('must not close healthy existing pane'); },
      });
      expect(existingCheck.exitCode).toBe(0);
      expect(JSON.parse(existingCheck.message)).toMatchObject({ pane: 'p-cx-1', existing: true });
      expect(livePanes.has('p-cx-1')).toBe(true);

      // 2. Missing / absent profiles refused BEFORE op:new
      const noProfReqs: ElsRequest[] = [];
      const noProf = await openSeat('HAND-CX-NOPROF', state, async (r) => { noProfReqs.push(r); return { exitCode: 0, message: '{"panes":[],"workspaces":[]}' }; }, { codexHome });
      expect(noProf.exitCode).toBe(1);
      expect(noProf.message).toContain('missing profile');
      expect(noProfReqs.some((r) => r.op === 'new')).toBe(false);

      const ghostReqs: ElsRequest[] = [];
      const ghost = await openSeat('HAND-CX-GHOST', state, async (r) => { ghostReqs.push(r); return { exitCode: 0, message: '{"panes":[],"workspaces":[]}' }; }, { codexHome });
      expect(ghost.exitCode).toBe(1);
      expect(ghost.message).toContain('missing-profile');
      expect(ghostReqs.some((r) => r.op === 'new')).toBe(false);

      // 3. Bare non-hand codex preserves legacy contract; hand-codex role requires profile
      expect(seatLaunchCommand('codex', {})).toEqual({ command: ['codex'] });
      expect(seatLaunchCommand('codex', { role: 'hand-codex' }, { codexHome })).toMatchObject({ error: expect.stringContaining('missing profile') });

      // 4. Readback failure when op:close returns rc=1 -> surfaces close error AND retry does NOT return existing:true
      livePanes.clear();
      closeMode = 'rc1';
      const failedCloseRc = await openSeat('HAND-CX-1', state, fakeEls, {
        codexHome,
        readback: async () => ({ exitCode: 126, stdout: '', stderr: 'Permission denied' }),
      });
      expect(failedCloseRc.exitCode).toBe(1);
      expect(failedCloseRc.message).toContain('Permission denied');
      expect(failedCloseRc.message).toContain('failed to close unverified pane');
      expect(failedCloseRc.message).toContain('close refused by server');
      expect(livePanes.size).toBe(1);

      // Retry while close still fails -> MUST NOT return existing:true (exitCode:0), even without readback option
      const retryStillStuck = await openSeat('HAND-CX-1', state, fakeEls, { codexHome });
      expect(retryStillStuck.exitCode).toBe(1);
      expect(retryStillStuck.message).toContain('unverified pane');

      // Retry once close succeeds -> closes the unverified pane and opens a fresh pane (existing: false)
      closeMode = 'ok';
      const recoveredAfterClose = await openSeat('HAND-CX-1', state, fakeEls, {
        codexHome,
        readback: async () => ({ exitCode: 0, stdout: 'WORK_NEXT_OK', stderr: '' }),
      });
      expect(recoveredAfterClose.exitCode).toBe(0);
      expect(JSON.parse(recoveredAfterClose.message)).toMatchObject({ existing: false, readback: { rc: 0, permissionDenied: false } });

      // 5. Readback throw when op:close throws -> surfaces close error AND retry refuses unverified pane
      livePanes.clear();
      closeMode = 'throw';
      const failedCloseThrow = await openSeat('HAND-CX-1', state, fakeEls, {
        codexHome,
        readback: async () => { throw new Error('socket timeout'); },
      });
      expect(failedCloseThrow.exitCode).toBe(1);
      expect(failedCloseThrow.message).toContain('socket timeout');
      expect(failedCloseThrow.message).toContain('close socket reset');
      const retryAfterThrow = await openSeat('HAND-CX-1', state, fakeEls, { codexHome });
      expect(retryAfterThrow.exitCode).toBe(1);
      expect(retryAfterThrow.message).toContain('unverified pane');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('HAND-SPAWN-CODEX-PERMISSION · SIM-WORLD supervisors/HAND-SPAWN-CODEX-PERMISSION (seeds 1..5 · both)', () => {
  test('supervisors/HAND-SPAWN-CODEX-PERMISSION passes across seeds 1..5 in legacy and graph engines', async () => {
    const stateRoot = makeTempDir('sim-hand-spawn-codex-');
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'HAND-SPAWN-CODEX-PERMISSION-SUPERVISORS',
          engine: 'both',
          seed,
          stateRoot,
          runId: `hand-spawn-codex-${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios.map((row) => [row.scenario, row.engine, row.verdict])).toEqual([
          ['HAND-SPAWN-CODEX-PERMISSION-SUPERVISORS', 'legacy', 'pass'],
          ['HAND-SPAWN-CODEX-PERMISSION-SUPERVISORS', 'graph', 'pass'],
        ]);
        for (const row of res.scenarios) {
          const logPath = join(row.dir, 'events.jsonl');
          expect(existsSync(logPath)).toBe(true);
          expect(readFileSync(logPath, 'utf-8')).toContain('supervisors:hand-spawn-codex-permission');
        }
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 30_000); // 출처: kernel.test.ts inline runs — allowance for a loaded gate host.
});
