// PROMISE-KEPT-GH-SECONDARY-RATE-LIMIT-1218 — GH-SECONDARY-RATE-LIMIT-1218 and GH-BYPASS-GAP-WATCH through the shipped gh-governor door
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  activeCooldown,
  cooldownPath,
  ghGovernorPolicyPath,
  governGhRun,
  parseGhGovernorPolicy,
  readLedgerWindow,
  type GovernorDeps,
} from '../../../kit/gh-governor/index.js';
import { readRateWindowFile, writeRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { readAuthorSource } from '../../../kit/review-mix/author.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-GH-SECONDARY-RATE-LIMIT-1218',
    title: 'GH-SECONDARY-RATE-LIMIT-1218 and GH-BYPASS-GAP-WATCH through the shipped gh-governor door',
    async run(ctx) {
      try {
        const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
        const incPolicy = loadIncidentPolicy().policy!;

        // 1. E1 + U1: Shipped door behavior on GraphQL refusal with 3824 remaining, plus explicit secondary limit global backoff.
        const root = mkdtempSync(join(ctx.universeRoot, 'gh-'));
        const log = join(root, 'calls');
        writeFileSync(join(root, 'gh'), `#!/bin/sh
echo "$ELN_GH_DOOR $*" >> "$CALL_LOG"
case "$*" in
  "pr view 47799") echo "GraphQL: API rate limit already exceeded for user ID 19355785." >&2; exit 1 ;;
  "pr view 47798") echo "You have exceeded a secondary rate limit." >&2; exit 1 ;;
esac
`, { mode: 0o755 });
        const start = Date.parse('2026-12-18T00:04:00Z');
        let now = start;
        const bucket = { limit: 5000, remaining: 4000, reset: start / 1000 + 1800 };
        writeRateWindowFile(root, { at: start, core: bucket, graphql: bucket });
        const governor = (seat: string): GovernorDeps => ({
          stateRoot: root,
          seat,
          now: () => now,
          policy,
          rateWindow: () => readRateWindowFile(root),
          refreshRateWindow: () => writeRateWindowFile(root, { at: now, core: bucket, graphql: { ...bucket, remaining: 3824 } }),
        });
        const call = async (seat: string, ...args: string[]) => {
          let out = '';
          let err = '';
          const status = await runGhDoor(args, {
            governor: governor(seat),
            cwd: root,
            env: { NODE_ENV: 'test', PATH: root, CALL_LOG: log },
            local: { openPrs: () => [] },
            io: { stdoutIsTTY: false, out: b => { out += b; }, err: b => { err += b; } },
          });
          ctx.recorder.event('gh', { seat, args, status, out, err });
          if (status === 75) assert.match(err, /GitHub cooldown/);
          return { status, out };
        };

        assert.equal((await call('worker', 'pr', 'view', '47799')).status, 1);
        assert.equal(readRateWindowFile(root)?.graphql?.remaining, 3824);
        assert.equal(activeCooldown(governor('worker')), null);
        assert.equal((await call('HQ', 'pr', 'list')).status, 75);
        const restCalls: string[] = [];
        const review = readAuthorSource(7, args => {
          const result = governGhRun(governor('review'), args, () => {
            restCalls.push(args[1]!);
            return {
              status: 0,
              stderr: Buffer.alloc(0),
              stdout: Buffer.from(args[1]!.includes('/commits')
                ? JSON.stringify([{ commit: { message: 'change' } }])
                : JSON.stringify({ title: 't', body: '', head: { ref: 'OP/x', sha: 'a'.repeat(40) } })),
            };
          });
          return { ok: result.status === 0, stdout: result.stdout, held: result.refused === 'cooldown', words: result.stderr.toString() };
        });
        assert.equal(review?.branch, 'OP/x');
        assert.equal(restCalls.length, 2);
        assert.equal((await call('watcher', 'api', 'repos/o/r')).status, 0);
        assert.deepEqual(await call('HQ', 'prs', '-R', 'o/r'), { status: 0, out: '[]\n' });
        now = start + 15_001;
        assert.equal((await call('worker', 'pr', 'view', '47799')).status, 1);
        assert.equal(activeCooldown(governor('worker'), 'graphql')?.durationSec, 30);
        assert.equal((await call('watcher', 'api', 'repos/o/r/issues/7')).status, 0);

        now += 30_001;
        assert.equal((await call('worker', 'pr', 'view', '47798')).status, 1);
        assert.equal(activeCooldown(governor('worker'))?.until, now + 120_000);
        assert.equal((await call('HQ', 'pr', 'list')).status, 75);
        assert.equal((await call('watcher', 'api', 'repos/o/r')).status, 75);
        assert.deepEqual(await call('HQ', 'prs', '-R', 'o/r'), { status: 0, out: '[]\n' });
        now += 119_999;
        assert.equal((await call('watcher', 'api', 'repos/o/r')).status, 75);
        now += 1;
        assert.equal((await call('HQ', 'pr', 'view', '47427')).status, 0);
        assert.equal(
          readFileSync(log, 'utf8'),
          '1 pr view 47799\n1 api repos/o/r\n1 pr view 47799\n1 api repos/o/r/issues/7\n1 pr view 47798\n1 pr view 47427\n',
        );
        assert.deepEqual(
          readLedgerWindow(root, start, now + 1).map(r => r.o),
          ['rate-limited', 'cooldown', 'ok', 'ok', 'ok', 'cache', 'rate-limited', 'ok', 'rate-limited', 'cooldown', 'cooldown', 'cache', 'cooldown', 'ok'],
        );

        // 2. C2 (GH-BYPASS-GAP-WATCH): unknown paginated consumption + 30m bypass gap watch through runGhDoor.
        const baseNow = Date.UTC(2026, 11, 22, 19, 50);
        const minute = 60_000;
        const gapRoot = mkdtempSync(join(ctx.universeRoot, 'gap-'));
        const gapDeps: GovernorDeps = {
          stateRoot: gapRoot,
          seat: 'HQ',
          now: () => baseNow,
          policy,
          rateWindow: () => ({ at: baseNow, core: { limit: 5000, remaining: 3731, reset: baseNow / 1000 + 1800 }, graphql: null }),
        };
        governGhRun(gapDeps, ['api', '--paginate', 'repos/o/r/pulls?state=open&per_page=100'], () =>
          ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('HTTP 502') }));
        governGhRun(gapDeps, ['api', 'repos/o/r'], () =>
          ({ status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('You have exceeded a secondary rate limit.') }));
        const reason = JSON.parse(readFileSync(cooldownPath(gapRoot), 'utf8')).reason as string;
        assert.ok(reason.includes('possible raw-gh bypass gap unavailable'), `unexpected cooldown reason: ${reason}`);

        let t = baseNow;
        let remaining = 3731;
        const attrRoot = mkdtempSync(join(ctx.universeRoot, 'attr-'));
        writeFileSync(join(attrRoot, 'gh'), '#!/bin/sh\necho "{}"\n', { mode: 0o755 });
        const attrDoor = (rem: number, atMs: number, callers: readonly { parent: string; count: number }[]) =>
          runGhDoor(['api', 'repos/o/r'], {
            governor: {
              stateRoot: attrRoot,
              seat: 'HQ',
              now: () => atMs,
              policy,
              rateWindow: () => ({ at: atMs, core: { limit: 5000, remaining: rem, reset: baseNow / 1000 + 3600 }, graphql: null }),
              directGhCallers: () => callers,
            },
            cwd: attrRoot,
            env: { NODE_ENV: 'test', PATH: attrRoot },
            io: { stdoutIsTTY: false, out: () => {}, err: () => {} },
          });

        assert.equal(await attrDoor(remaining, t, [{ parent: 'open-pr-files-cache', count: 980 }, { parent: 'manual-script.sh', count: 12 }]), 0);
        const incidents1 = readIncidents({ stateRoot: attrRoot, policy: incPolicy }).filter(r => r.key.startsWith('gh-bypass-gap:'));
        assert.equal(incidents1.length, 1);
        assert.equal(incidents1[0]!.key, 'gh-bypass-gap:rest:open-pr-files-cache');
        assert.ok(incidents1[0]!.meta.detail.includes('open-pr-files-cache ×980'));
        assert.ok(incidents1[0]!.meta.detail.includes('manual-script.sh ×12'));
        assert.ok(incidents1[0]!.meta.detail.includes('1269'));

        t = baseNow + 10 * minute;
        assert.equal(await attrDoor(remaining, t, [{ parent: 'open-pr-files-cache', count: 980 }]), 0);
        t = baseNow + 30 * minute;
        assert.equal(await attrDoor(remaining, t, [{ parent: 'open-pr-files-cache', count: 980 }]), 0);
        const mail = openMsgStore(join(attrRoot, 'msg', 'messages.db'));
        const mails = mail.list(incidents1[0]!.owner, 0, 50).filter(m => m.body.includes('gh-bypass-gap:rest:open-pr-files-cache'));
        mail.close();
        const incidents2 = readIncidents({ stateRoot: attrRoot, policy: incPolicy }).filter(r => r.key.startsWith('gh-bypass-gap:'));
        assert.equal(incidents2.length, 1);
        assert.equal(mails.length, 1);

        t = baseNow + 60 * minute;
        remaining = 4950;
        assert.equal(await runGhDoor(['api', 'repos/o/r'], {
          governor: {
            stateRoot: attrRoot,
            seat: 'HQ',
            now: () => t,
            policy,
            rateWindow: () => ({ at: t, core: { limit: 5000, remaining, reset: t / 1000 + 1800 }, graphql: null }),
            directGhCallers: () => [],
          },
          cwd: attrRoot,
          env: { NODE_ENV: 'test', PATH: attrRoot },
          io: { stdoutIsTTY: false, out: () => {}, err: () => {} },
        }), 0);
        const resolved = readIncidents({ stateRoot: attrRoot, policy: incPolicy }).filter(r => r.key.startsWith('gh-bypass-gap:'));
        assert.equal(resolved[0]?.state, 'resolved');

        const unkRoot = mkdtempSync(join(ctx.universeRoot, 'unk-'));
        writeFileSync(join(unkRoot, 'gh'), '#!/bin/sh\necho "{}"\n', { mode: 0o755 });
        assert.equal(await runGhDoor(['api', 'repos/o/r'], {
          governor: {
            stateRoot: unkRoot,
            seat: 'HQ',
            now: () => baseNow,
            policy,
            rateWindow: () => ({ at: baseNow, core: { limit: 5000, remaining: 3731, reset: baseNow / 1000 + 1800 }, graphql: null }),
            directGhCallers: () => [],
          },
          cwd: unkRoot,
          env: { NODE_ENV: 'test', PATH: unkRoot },
          io: { stdoutIsTTY: false, out: () => {}, err: () => {} },
        }), 0);
        const unkIncidents = readIncidents({ stateRoot: unkRoot, policy: incPolicy }).filter(r => r.key.startsWith('gh-bypass-gap:'));
        assert.equal(unkIncidents.length, 1);
        assert.equal(unkIncidents[0]!.key, 'gh-bypass-gap:rest:unknown');
        assert.ok(unkIncidents[0]!.meta.detail.includes('이름 모름'));
        assert.ok(unkIncidents[0]!.meta.detail.includes('1269'));

        ctx.recorder.event('promise-kept', { secondary: true, bypassGapWatch: true });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error).replaceAll('\n', ' '), 'PROMISE-KEPT-GH-SECONDARY-RATE-LIMIT-1218');
      }
    },
  },
];
