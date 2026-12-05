import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';

// The parent gate runs `bun test` with the harness TMPDIR, which can sit inside the guarded operating root
// (`~/.elanous/**`). A sim state root created there gets its real rail-ledger append refused by the
// test-write-guard (`appendStage` → `assertNotTestWritingOps`), so the scene reds at the rail-actor check with
// an unregistered reason instead of xfail-ing on the registered rc=2 predicate. Scratch roots go where the
// guard never protects: tmpdir() when it is outside the ops root, else /tmp.
function scratchStateRoot(): string {
  const base = isInsideOpsRoot(join(tmpdir(), 'sim-release-tail-verify-notes-probe')) ? '/tmp' : tmpdir();
  return mkdtempSync(join(base, 'sim-release-tail-verify-notes-'));
}

describe('release/RELEASE-TAIL-VERIFY-NOTES sim scene', () => {
  test('verifies #41966 rail-actor and docs-result paths and marks the injected self-update rc=2 literal check as registered xfail', async () => {
    const stateRoot = scratchStateRoot();
    try {
      const summary = await runSimWorlds({
        worldId: 'release',
        only: 'RELEASE-TAIL-VERIFY-NOTES',
        seed: 1,
        engine: 'both',
        stateRoot,
        isolate: 'inline',
        expectBaseFile: null,
        runId: 'test-release-tail-verify-notes',
      });
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.length).toBe(2);
      for (const row of summary.scenarios) {
        expect(row.verdict).toBe('xfail');
        const eventsPath = join(row.dir, 'events.jsonl');
        expect(existsSync(eventsPath)).toBe(true);
        const events = readFileSync(eventsPath, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { kind: string; data: Record<string, unknown> });

        const byKind = new Map(events.map((e) => [e.kind, e.data]));
        expect(byKind.get('release-graph.local-docs-wiring')?.ok).toBe(true);
        expect(byKind.get('self-update.rail-actor')?.ok).toBe(true);
        expect(byKind.get('verify.post-publish-local-docs')?.ok).toBe(true);
        expect(byKind.get('verify.notes-http-200')?.ok).toBe(true);
        expect(byKind.get('verify.unreadable-notes-local-docs-fallback')?.ok).toBe(true);
        expect(byKind.get('verify.failed-docs-fails-closed')?.ok).toBe(true);
        expect(byKind.get('verify.fail-closed-edges')?.ok).toBe(true);

        const injected = byKind.get('verify.injected-self-update-rc2');
        expect(injected?.ok).toBe(false);
        expect(injected?.verifyRc).toBe(1);
        expect(injected?.injectedSelfUpdateRc).toBe(2);
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
});
