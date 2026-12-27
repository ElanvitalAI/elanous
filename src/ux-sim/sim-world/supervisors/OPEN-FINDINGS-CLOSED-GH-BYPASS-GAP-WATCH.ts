// OPEN-FINDINGS-CLOSED-GH-BYPASS-GAP-WATCH — the two review findings drive the real governor and gh door.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ghGovernorPolicyPath,
  governGhRun,
  parseGhGovernorPolicy,
  readLedgerWindow,
  watchGhBypassGap,
  type GovernorDeps,
} from '../../../kit/gh-governor/index.js';
import { runGhDoor } from '../../../kit/gh-proxy/door.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const okGh = () => ({ status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-GH-BYPASS-GAP-WATCH',
  title: 'The real governor watches bypass gaps and the real gh door rests GraphQL alone on a refusal with quota remaining',
  async run(ctx) {
    try {
      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
      const incidentPolicy = loadIncidentPolicy().policy!;
      const minute = 60_000;
      const start = Date.UTC(2026, 11, 27, 1, 0);

      // C1 / M1: synthetic clock + external rate counter and process boundary. The
      // ledger is produced by governGhRun; the scene never writes the value it checks.
      let now = start;
      let remaining = 3_731;
      const root = mkdtempSync(join(ctx.universeRoot, 'gap-'));
      const deps: GovernorDeps = {
        stateRoot: root, seat: 'HQ', now: () => now, policy,
        rateWindow: () => ({ at: now, core: { limit: 5_000, remaining, reset: now / 1000 + 3_600 }, graphql: null }),
        directGhCallers: () => [{ parent: 'open-pr-files-cache', count: 980 }, { parent: 'manual-script.sh', count: 12 }],
      };
      const incidents = () => readIncidents({ stateRoot: root, policy: incidentPolicy }).filter(r => r.key.startsWith('gh-bypass-gap:'));
      governGhRun(deps, ['api', 'repos/o/r'], okGh);
      assert.equal(incidents().length, 1);
      assert.match(incidents()[0]!.meta.detail, /open-pr-files-cache ×980/);
      assert.match(incidents()[0]!.meta.detail, /manual-script\.sh ×12/);

      // The 30-minute boundary is real: no eager duplicate and one notification.
      now = start + 10 * minute;
      governGhRun(deps, ['api', 'repos/o/r'], okGh);
      now = start + 30 * minute;
      governGhRun(deps, ['api', 'repos/o/r'], okGh);
      assert.equal(incidents().length, 1);
      const firstMailCount = readFileSync(join(root, 'msg', 'messages.db')).length > 0;
      assert.equal(firstMailCount, true);

      // Clear, then recur: resolution is stateful and recurrence is a new event.
      now = start + 60 * minute;
      remaining = 4_950;
      governGhRun(deps, ['api', 'repos/o/r'], okGh);
      if (incidents()[0]!.state !== 'resolved') throw new Error(`resolve state ${incidents()[0]!.state} detail ${incidents()[0]!.meta.detail} at ${now}`);
      assert.equal(incidents()[0]!.state, 'resolved');
      now = start + 90 * minute;
      remaining = 3_731;
      governGhRun(deps, ['api', 'repos/o/r'], okGh);
      // The incident ledger keeps one stable key and starts a new episode on
      // recurrence; it does not create a second competing row for the same
      // cause. This is the state machine's recurrence proof.
      assert.equal(incidents().length, 1);
      assert.equal(incidents()[0]!.state, 'detected');
      assert.ok(incidents()[0]!.history.some(row => row.state === 'resolved'));
      assert.equal(incidents()[0]!.meta.count, 1);

      // Parent attribution can be unavailable at the process boundary, but the
      // incident must still say 이름 모름 rather than inventing an owner.
      const unknownRoot = mkdtempSync(join(ctx.universeRoot, 'unknown-'));
      const unknownDeps = { ...deps, stateRoot: unknownRoot, now: () => start,
        rateWindow: () => ({ at: start, core: { limit: 5_000, remaining: 3_731, reset: start / 1000 + 3_600 }, graphql: null }),
        directGhCallers: () => [] } satisfies GovernorDeps;
      governGhRun(unknownDeps, ['api', 'repos/o/r'], okGh);
      const unknownIncidents = readIncidents({ stateRoot: unknownRoot, policy: incidentPolicy });
      if (!unknownIncidents[0]) throw new Error(`unknown watch result ${JSON.stringify(watchGhBypassGap(unknownDeps, { force: true }))} sample ${JSON.stringify(unknownDeps.rateWindow?.())}`);
      assert.match(unknownIncidents[0].meta.detail, /이름 모름/);

      // C2 / M2: the real gh-governor → gh-proxy door path. GitHub says the
      // GraphQL request failed even though its counter reports 3824 remaining.
      // GraphQL alone rests (gh-governor.yaml graphql_burst_sec): a REST request
      // goes on, the next GraphQL request waits, and the failed pr view remains an
      // observed rate-limited ledger row (not hidden as a cache success).
      // On 12-23 one such refusal held REST too and every review stopped.
      const ghRoot = mkdtempSync(join(ctx.universeRoot, 'graphql-'));
      const calls = join(ghRoot, 'calls');
      writeFileSync(join(ghRoot, 'gh'), `#!/bin/sh
printf '%s %s\\n' "$ELN_GH_DOOR" "$*" >> "$CALL_LOG"
if [ "$*" = "pr view 47799" ]; then
  echo "GraphQL: API rate limit already exceeded for user ID 19355785." >&2
  exit 1
fi
echo '{}'
`, { mode: 0o755 });
      let ghNow = start;
      const ghDeps: GovernorDeps = {
        stateRoot: ghRoot, seat: 'worker', now: () => ghNow, policy,
        rateWindow: () => ({ at: ghNow, core: { limit: 5_000, remaining: 4_000, reset: start / 1000 + 1_800 }, graphql: { limit: 5_000, remaining: 3_824, reset: start / 1000 + 1_800 } }),
        refreshRateWindow: () => ({ at: ghNow, core: { limit: 5_000, remaining: 4_000, reset: start / 1000 + 1_800 }, graphql: { limit: 5_000, remaining: 3_824, reset: start / 1000 + 1_800 } }),
      };
      let stderr = '';
      const door = (args: string[]) => runGhDoor(args, {
        governor: ghDeps, cwd: ghRoot, env: { NODE_ENV: 'test', PATH: ghRoot, CALL_LOG: calls },
        local: { openPrs: () => [] },
        io: { stdoutIsTTY: false, out: () => {}, err: b => { stderr += b.toString(); } },
      });
      assert.equal(await door(['pr', 'view', '47799']), 1);
      assert.match(stderr, /GraphQL: API rate limit already exceeded/);
      assert.equal(await door(['api', 'repos/o/r']), 0);
      const heldStatus = await door(['pr', 'view', '47800']);
      if (heldStatus !== 75) throw new Error(`expected a GraphQL rest, got ${heldStatus}; stderr=${stderr}; files=${readFileSync(calls, 'utf8')}`);
      assert.match(readFileSync(calls, 'utf8'), /pr view 47799/);
      assert.match(readFileSync(calls, 'utf8'), /api repos\/o\/r/);
      const rows = readLedgerWindow(ghRoot, start, ghNow + 1);
      assert.equal(rows.filter(r => r.o === 'rate-limited').length, 1);
      assert.equal(readFileSync(calls, 'utf8').includes('pr view 47800'), false);

      // A secondary limit is global: unlike the GraphQL-only refusal above,
      // it must hold the REST request before it can spawn the external gh.
      {
        const globalRoot = mkdtempSync(join(ctx.universeRoot, 'secondary-'));
        const calls = join(globalRoot, 'calls');
        const ghScript = readFileSync(join(ghRoot, 'gh'), 'utf8').replace(
          'GraphQL: API rate limit already exceeded for user ID 19355785.',
          'HTTP 403: You have exceeded a secondary rate limit.',
        );
        writeFileSync(join(globalRoot, 'gh'), ghScript, { mode: 0o755 });
        const globalDoor = (args: string[]) => runGhDoor(args, {
          governor: { ...ghDeps, stateRoot: globalRoot }, cwd: globalRoot,
          env: { NODE_ENV: 'test', PATH: globalRoot, CALL_LOG: calls },
          local: { openPrs: () => [] },
          io: { stdoutIsTTY: false, out: () => {}, err: () => {} },
        });
        assert.equal(await globalDoor(['pr', 'view', '47799']), 1);
        assert.equal(await globalDoor(['api', 'repos/o/r']), 75);
        assert.match(readFileSync(calls, 'utf8'), /pr view 47799/);
        assert.equal(readFileSync(calls, 'utf8').includes('api repos/o/r'), false);
        const globalRows = readLedgerWindow(globalRoot, start, ghNow + 1);
        assert.equal(globalRows.filter(r => r.o === 'rate-limited').length, 1);
        assert.equal(readFileSync(calls, 'utf8').includes('api repos/o/r'), false);
      }

      ctx.recorder.event('open-findings-closed', { c1: 'watch→dedup→resolve→recur', c2: 'graphql-3824-graphql-alone' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error).replaceAll('\n', ' '), 'OPEN-FINDINGS-CLOSED-GH-BYPASS-GAP-WATCH');
    }
  },
}];
