// PR #49169: exercise real lease-derived reviewer independence through the review loop.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { acquireLease, cellWriterLeasePath, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';

test('Codex lease excludes sticky Terra and unknown lineage stays unknown', () => {
  const root = mkdtempSync(join(process.env.SIM_UNIVERSE_ROOT || tmpdir(), 'clear-fu-49169-'));
  try {
    const store = fileLeaseStore(cellWriterLeasePath(root));
    for (const [pr, brain] of [[71, 'codex'], [72, null]] as const) {
      expect(acquireLease(store, { cell: `OPS-${pr}`, version: 'fixture', seat: 'fixture', worktree: '', head: 'unknown', nowMs: 0,
        assignment: { worker: 'fixture', brain, door: 'fleet-spawn', host: null } }).ok).toBe(true);
    }
    const deps = liveReviewLoopDeps({ stateRoot: root, card: loadCard('review-loop') }, {
      resolveRepo: () => ({ root: null, slug: null }),
      runGh(args) {
        const pr = Number(args[1]?.match(/pulls\/(\d+)/)?.[1]);
        return { ok: true, stdout: JSON.stringify(args[1]?.includes('/commits?') ? [] : {
          title: '', body: `칸: OPS-${pr}`, head: { ref: 'feature/gemini', sha: 'a'.repeat(40) },
        }) };
      },
    });
    const policy = { ...loadReviewMixPolicy(), mix: { terra: 100, 'claude-acp': 0, 'gemini-acp': 0 }, whenBlocked: ['terra', 'gemini-acp'] as const };
    const known = deps.authorFamilies!(71, 'a'.repeat(40));
    const unknown = deps.authorFamilies!(72, 'a'.repeat(40));
    expect(known).toEqual(['codex']);
    expect(unknown).toEqual([]);
    const decision = decideReviewer({ pr: 71, policy, signals: null, authorFamilies: known!, stickyReview: { reviewer: 'terra', subject: 'previous review', failing: {} } });
    expect(decision.reviewer).toBe('gemini-acp');
    expect(decision.blocked.terra).toBe('independence: author codex');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
