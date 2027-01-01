// PROMISE-KEPT-CLEAN-SWITCH-STOPS-EVERY-DOOR — The removal command refuses without a yes from the clean switch and reports the refusing value
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanDecision, loadRoomPolicy } from '../../../guardian/host-room.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { handWorktreeAgeGc } from '../../../kit/hand-workspace/cli.js';
import { liveHandWtAgeDeps, loadHandWtAgePolicy } from '../../../kit/reap/hand-wt-age.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-CLEAN-SWITCH-STOPS-EVERY-DOOR',
    title: 'The removal command refuses without a yes from the clean switch and reports the refusing value',
    async run(ctx) {
      try {
        const root = ctx.universeRoot;
        const host = 'worker';
        const home = join(root, 'home');
        const hands = join(home, 'hands');
        const hqRoot = join(home, 'elanous-hq');
        mkdirSync(hands, { recursive: true });
        mkdirSync(hqRoot, { recursive: true });

        // 1. Drive the shipped CLI entry (`bin/elanous.mjs hand workspace gc --worktrees`)
        const cliBin = resolve(process.cwd(), 'bin/elanous.mjs');
        const cliCases: ReadonlyArray<{ args: readonly string[]; expectedRefusal: string }> = [
          { args: ['--apply', '--allowed-by', 'host-room.yaml#clean=0'], expectedRefusal: 'host-room.yaml#clean=0' },
          { args: ['--apply', '--allowed-by', 'host-room.yaml#clean=unknown'], expectedRefusal: 'host-room.yaml#clean=unknown' },
          { args: ['--apply', '--allowed-by', '   '], expectedRefusal: 'host-room.yaml#clean=unknown' },
          { args: ['--apply'], expectedRefusal: 'host-room.yaml#clean=unknown' },
          { args: ['--last', '--detach', '--allowed-by', 'host-room.yaml#clean=0'], expectedRefusal: 'host-room.yaml#clean=0' },
        ];
        for (const c of cliCases) {
          const r = spawnElanousSync(
            ['hand', 'workspace', 'gc', '--worktrees', '--json', '--hq-root', hqRoot, '--hq-host', 'hq', ...c.args],
            {
              bin: cliBin,
              stateDir: join(root, 'state'), // its own folder: the test check refuses the settings of the HOME it is given
              encoding: 'utf8',
              env: { ...process.env, HOME: home },
              timeout: 30_000,
            },
          );
          const stderrText = String(r.stderr ?? '');
          const stdoutText = String(r.stdout ?? '');
          assert.equal(r.status, 0, `shipped CLI exited ${r.status} for ${c.args.join(' ')}: ${stderrText}`);
          assert.ok(stderrText.includes('removal refused'), `expected refusal in stderr for ${c.args.join(' ')}: ${stderrText}`);
          assert.ok(stderrText.includes(c.expectedRefusal), `expected ${c.expectedRefusal} in stderr: ${stderrText}`);
          const parsed = JSON.parse(stdoutText.trim().split('\n').pop() ?? '{}') as { apply?: boolean; started?: boolean };
          assert.equal(parsed.apply, false, `expected apply=false for ${c.args.join(' ')}`);
          assert.notEqual(parsed.started, true, `expected started!==true for ${c.args.join(' ')}`);
        }

        // 2. Drive handWorktreeAgeGc against synthetic folders with clock + disk fakes to verify resulting folder state
        const fleet = join(home, 'fleet-work');
        const ended = join(fleet, 'fc-20261224-1');
        const busy = join(fleet, 'fc-20261224-2');
        const unsaved = join(fleet, 'fc-20261224-3');
        for (const dir of [ended, busy, unsaved]) {
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, 'goals.json'), '{}');
          writeFileSync(join(dir, 'batch.rc'), '0');
        }
        const checkout = join(unsaved, 'checkout');
        mkdirSync(checkout);
        execFileSync('git', ['init', '-q', checkout]);
        execFileSync('git', ['-C', checkout, '-c', 'user.name=sim', '-c', 'user.email=sim@sim', 'commit', '-q', '--allow-empty', '-m', 'local-only']);

        const start = Date.now() + 10 * 86_400_000;
        const wait = loadHandWtAgePolicy().listedForMin;
        const runGc = async (minutes: number, options: { apply?: boolean; last?: boolean; detach?: boolean; allowedBy?: string }) => {
          let out = '';
          let err = '';
          const stdout = process.stdout.write;
          const stderr = process.stderr.write;
          process.stdout.write = ((s: string | Uint8Array) => { out += String(s); return true; }) as typeof stdout;
          process.stderr.write = ((s: string | Uint8Array) => { err += String(s); return true; }) as typeof stderr;
          try {
            await handWorktreeAgeGc(
              { ...options, json: true, hqHost: 'hq', fleetBelowGb: '60' },
              {
                home,
                root: hands,
                host,
                deps: { ...liveHandWtAgeDeps, freeMb: () => 100, now: () => new Date(start + minutes * 60_000), busyPaths: () => [join(busy, 'process')] },
                source: { openHeads: () => new Set<string>(), cwds: () => [] },
              },
            );
          } finally {
            process.stdout.write = stdout;
            process.stderr.write = stderr;
          }
          return { receipt: JSON.parse(out.trim().split('\n').pop() ?? '{}') as { apply?: boolean; removed?: string[] }, stderr: err };
        };

        // List ended folder at t=0 with clean=1
        const listed = await runGc(0, { apply: true, allowedBy: 'host-room.yaml#clean=1' });
        assert.equal(listed.receipt.apply, true);
        assert.ok(existsSync(ended), 'ended folder stays until listedForMin elapses');

        // Past listedForMin: non-yes values must refuse, report the refusing value, and keep ended folder
        const refusedInputs: ReadonlyArray<{ allowedBy?: string; expected: string }> = [
          { allowedBy: 'host-room.yaml#clean=0', expected: 'host-room.yaml#clean=0' },
          { allowedBy: 'host-room.yaml#clean=unknown', expected: 'host-room.yaml#clean=unknown' },
          { allowedBy: 'no', expected: 'no' },
          { allowedBy: '   ', expected: 'host-room.yaml#clean=unknown' },
          { expected: 'host-room.yaml#clean=unknown' },
        ];
        for (const c of refusedInputs) {
          const r = await runGc(wait + 1, { apply: true, ...(c.allowedBy !== undefined ? { allowedBy: c.allowedBy } : {}) });
          assert.equal(r.receipt.apply, false, `expected apply=false when allowedBy=${JSON.stringify(c.allowedBy)}`);
          assert.ok(r.stderr.includes('removal refused'), `expected removal refused in stderr: ${r.stderr}`);
          assert.ok(r.stderr.includes(c.expected), `expected ${c.expected} in stderr: ${r.stderr}`);
          assert.ok(existsSync(ended), `ended folder must remain when allowedBy=${JSON.stringify(c.allowedBy)}`);
        }

        // With explicit yes from host-room.yaml#clean_host=worker, ended folder is removed while busy and unsaved remain
        const policy = { ...loadRoomPolicy(), clean: 0 as const, clean_host: host };
        const decision = cleanDecision(policy, host);
        assert.equal(decision.allowed, true);
        assert.equal(decision.value, 'host-room.yaml#clean_host=worker');
        const applied = await runGc(wait + 1, { apply: true, allowedBy: decision.value });
        assert.equal(applied.receipt.apply, true);
        assert.equal(applied.stderr, '');
        assert.ok(!existsSync(ended), 'ended folder should be removed when switch says yes');
        assert.ok(existsSync(busy), 'busy folder must remain');
        assert.ok(existsSync(unsaved), 'unsaved folder must remain');

        ctx.recorder.event('promise-kept-clean-switch', {
          cliCases: cliCases.length,
          refusedInputs: refusedInputs.length,
          endedRemovedOnYes: !existsSync(ended),
        });
        return { ok: true };
      } catch (e) {
        return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e));
      }
    },
  },
];
