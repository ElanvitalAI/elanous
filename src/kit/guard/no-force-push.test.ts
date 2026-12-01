import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GIT_ZERO_SHA,
  evaluateGitPushCommand,
  evaluatePrePushRefUpdates,
  loadNoForcePushPolicy,
  parsePrePushStdin,
  readForcePushIncidents,
  recordForcePushIncident,
} from './no-force-push.js';

describe('GIT-NO-FORCE-PUSH-GUARD', () => {
  test('loads policy YAML with forbidden flags and git merge origin/main guidance', () => {
    const policy = loadNoForcePushPolicy();
    expect(policy.cellId).toBe('GIT-NO-FORCE-PUSH-GUARD');
    expect(policy.guidanceCommand).toBe('git merge origin/main');
    expect(policy.forbidForcedRefspecPrefix).toBe(true);
    expect(policy.forbidNonFastForwardPush).toBe(true);
  });

  test('blocks --force, --force-with-lease, -f, combined -fu, and +refspec with merge guidance & incident log', () => {
    const dir = mkdtempSync(join(tmpdir(), 'no-force-push-'));
    const ledgerPath = join(dir, 'incidents.jsonl');
    try {
      const cases = [
        ['git', 'push', '--force', 'origin', 'feat/a'],
        ['git', 'push', '--force-with-lease', 'origin', 'feat/a'],
        ['git', 'push', '--force-with-lease=feat/a:abc', 'origin', 'feat/a'],
        ['git', '-C', '/repo', 'push', '-f', 'origin', 'feat/a'],
        ['git', 'push', '-fu', 'origin', 'feat/a'],
        ['git', 'push', 'origin', '+HEAD:refs/heads/feat/a'],
      ];

      for (const argv of cases) {
        const dec = evaluateGitPushCommand(argv, {
          ledgerPath,
          seatId: 'SEAT-ALPHA',
          branch: 'feat/a',
          nowMs: 1_750_000_000_000,
        });
        expect(dec.allowed).toBe(false);
        expect(dec.guidance).toBe('git merge origin/main');
        expect(dec.message).toContain('git merge origin/main');
      }

      const incidents = readForcePushIncidents(ledgerPath);
      expect(incidents).toHaveLength(cases.length);
      expect(incidents[0]?.bypassed).toBe(false);

      // Normal fast-forward push and non-push git commands remain allowed.
      expect(evaluateGitPushCommand(['git', 'push', '-u', 'origin', 'feat/a']).allowed).toBe(true);
      expect(evaluateGitPushCommand(['git', 'commit', '-m', 'mention --force']).allowed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects non-fast-forward pre-push ref updates while permitting fast-forward and new branches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pre-push-guard-'));
    const ledgerPath = join(dir, 'incidents.jsonl');
    const localSha = 'a'.repeat(40);
    const remoteSha = 'b'.repeat(40);
    try {
      const updates = parsePrePushStdin(
        [
          `refs/heads/feat-new ${localSha} refs/heads/feat-new ${GIT_ZERO_SHA}`,
          `refs/heads/feat-ff ${localSha} refs/heads/feat-ff ${remoteSha}`,
          `refs/heads/feat-rewritten ${localSha} refs/heads/feat-rewritten ${'c'.repeat(40)}`,
        ].join('\n'),
      );
      expect(updates).toHaveLength(3);

      const res = evaluatePrePushRefUpdates(
        updates,
        (anc, desc) => anc === remoteSha && desc === localSha,
        { ledgerPath, seatId: 'SEAT-BETA', nowMs: 1_750_000_001_000 },
      );
      expect(res.allowed).toBe(false);
      expect(res.guidance).toBe('git merge origin/main');
      expect(res.blockedUpdates).toHaveLength(1);
      expect(res.blockedUpdates[0]?.update.remoteRef).toBe('refs/heads/feat-rewritten');

      // Explicit bypass event is also durably recorded to the same ledger.
      recordForcePushIncident(ledgerPath, {
        schema: 1,
        timestampMs: 1_750_000_002_000,
        policyId: 'git-no-force-push-guard',
        seatId: 'SEAT-BETA',
        branch: 'refs/heads/feat-rewritten',
        code: 'non_fast_forward_push',
        matchedToken: 'hook-bypass',
        bypassed: true,
        guidance: 'git merge origin/main',
        detail: 'operator recorded bypass event',
      });
      const rows = readForcePushIncidents(ledgerPath);
      expect(rows).toHaveLength(2);
      expect(rows[1]?.bypassed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
