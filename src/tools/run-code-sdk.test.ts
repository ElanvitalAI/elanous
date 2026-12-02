// RUNCODE-TYPED-SDK (0.4.12 · P1 · Code mode step 3):
// Verifies read-only typed `eln` SDK execution for branching tasks in 1 turn,
// WORKER-UNIFY kind:script contract, background capsule routing, fail-closed sandbox,
// and tamper-evident promote-to-signed-recipe verification.

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertReadOnlyRunCodeSource,
  buildRunCodeWorkerSpec,
  classifyRunCodeCapsule,
  executeReadOnlyRunCode,
  loadRunCodePolicy,
  promoteRunCodeToSignedRecipe,
  resolveConfinedReadPath,
  verifySignedRunCodeRecipe,
} from './run-code-sdk.js';

const temps: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('RUNCODE-TYPED-SDK — branching execution, worker kind:script, and capsule routing', () => {
  test('executes multi-branch work+PR+file triage in 1 RunCode turn with redaction and kind:script events', async () => {
    const cwd = makeTempDir('runcode-branch-');
    writeFileSync(join(cwd, 'notes.txt'), 'owner=HAND-AGY-4 token=sk-or-v1-abcdef0123456789abcdef0123456789\n', 'utf8');

    const result = await executeReadOnlyRunCode(
      {
        label: 'triage-unclaimed',
        code: `
          const cells = await eln.work.list('0.4.12');
          const unclaimed = [];
          for (const cell of cells) {
            const who = await eln.work.who(String(cell.id), '0.4.12');
            if (!who || !who.openPr) {
              const prs = await eln.pr.list(String(cell.id));
              if (prs.length === 0) unclaimed.push(cell.id);
            }
          }
          const note = await eln.files.read('notes.txt');
          return { unclaimed, notePreview: note.trim() };
        `,
      },
      {
        cwd,
        workList: async () => [
          { id: 'CELL-A', status: 'yellow' },
          { id: 'CELL-B', status: 'yellow' },
          { id: 'CELL-C', status: 'yellow' },
        ],
        workWho: async (id) => (id === 'CELL-A' ? { openPr: '#100' } : null),
        prList: async (id) => (id === 'CELL-B' ? [{ number: 101, state: 'MERGED' }] : []),
      },
    );

    expect(result.ok).toBe(true);
    expect(result.workerSpec.kind).toBe('script');
    expect(result.workerSpec.isolation).toBe('inline-isolated');
    expect(result.capsule.mode).toBe('sync');
    // 1 work.list + 3 work.who + 2 pr.list + 1 files.read = 7 SDK calls collapsed into 1 LLM turn!
    expect(result.sdkCallsUsed).toBe(7);
    expect((result.value as { unclaimed: string[] }).unclaimed).toEqual(['CELL-C']);
    expect(result.outputText).not.toContain('sk-or-v1-abcdef0123456789abcdef0123456789');
    expect(result.outputText).toContain('token=***');
    expect(result.events.some((e) => e.kind === 'state' && e.state === 'done')).toBe(true);
    expect(result.events.some((e) => e.kind === 'tool' && e.name === 'RunCode' && e.phase === 'end' && e.ok === true)).toBe(true);
  });

  test('routes long-running or explicit-background RunCode into detached background capsule', () => {
    const policy = loadRunCodePolicy();
    expect(policy.defaultTimeoutMs).toBe(10_000);
    const shortBudget = Math.floor(policy.backgroundCapsuleThresholdMs / 2);
    const longBudget = policy.backgroundCapsuleThresholdMs * 2;
    const bgBudget = Math.floor(policy.backgroundCapsuleThresholdMs / 3);
    expect(classifyRunCodeCapsule({ timeoutMs: shortBudget }, policy).mode).toBe('sync');
    expect(classifyRunCodeCapsule({ timeoutMs: longBudget }, policy)).toMatchObject({
      mode: 'detach',
      reason: 'exceeds-sync-cap',
    });
    expect(classifyRunCodeCapsule({ timeoutMs: bgBudget, background: true }, policy)).toMatchObject({
      mode: 'detach',
      reason: 'explicit-background',
    });
    const spec = buildRunCodeWorkerSpec({ code: 'return await eln.status();', timeoutMs: longBudget, label: 'bg' }, policy);
    expect(spec.kind).toBe('script');
    expect(spec.budget.wallClockMs).toBe(longBudget);
  });
});

describe('RUNCODE-TYPED-SDK — fail-closed read-only sandbox & capability bounds', () => {
  test('rejects spawn, fs write, fetch, process.env, eval, dynamic import, and workspace traversal', async () => {
    const cwd = makeTempDir('runcode-sandbox-');
    const forbiddenSnippets = [
      'return Bun.spawn(["ls"]);',
      'return fetch("https://example.com");',
      'return process.env.SECRET;',
      'return writeFileSync("x", "y");',
      'return eval("1+1");',
      'return import("node:fs");',
      'return globalThis.process;',
    ];
    for (const snippet of forbiddenSnippets) {
      expect(() => assertReadOnlyRunCodeSource(snippet)).toThrow(/read-only violation/);
      const res = await executeReadOnlyRunCode({ code: snippet }, { cwd });
      expect(res.ok).toBe(false);
      expect(res.sdkCallsUsed).toBe(0);
    }

    expect(() => resolveConfinedReadPath(cwd, '../etc/passwd')).toThrow(/escapes workspace/);
    expect(() => resolveConfinedReadPath(cwd, '/etc/passwd')).toThrow(/must be relative/);

    const capDenied = await executeReadOnlyRunCode(
      { code: 'return await eln.git.log(5);', capabilities: ['status.read'] },
      { cwd },
    );
    expect(capDenied.ok).toBe(false);
    expect(capDenied.error).toContain('capability denied: git.read');

    const smallCallLimit = 3; // 출처: RUNCODE-TYPED-SDK unit budget ceiling
    const budgetExceeded = await executeReadOnlyRunCode(
      { code: 'for (let i = 0; i < 5; i++) await eln.status(); return true;' },
      { cwd },
      { ...loadRunCodePolicy(), maxSdkCalls: smallCallLimit },
    );
    expect(budgetExceeded.ok).toBe(false);
    expect(budgetExceeded.error).toContain('budget exceeded');
  });
});

describe('RUNCODE-TYPED-SDK — promote to signed recipe (tamper-evident)', () => {
  test('promotes read-only script to signed recipe and fails closed on tampering or wrong key', () => {
    const signingKey = 'unit-test-recipe-signing-key-32bytes';
    const recipe = promoteRunCodeToSignedRecipe({
      recipeId: 'rcp-triage-0412',
      name: 'Unclaimed cell triage',
      description: 'Find yellow cells with zero active lines and zero PRs',
      code: 'const s = await eln.status(); return s;',
      capabilities: ['status.read', 'work.read'],
      promotedBy: 'HAND-AGY-4',
      signingKey,
    });

    expect(recipe.readOnly).toBe(true);
    expect(verifySignedRunCodeRecipe(recipe, signingKey)).toEqual({ ok: true });
    expect(verifySignedRunCodeRecipe(recipe, 'different-signing-key-32bytes-xxxx')).toEqual({
      ok: false,
      reason: 'signature-mismatch',
    });

    // Tampering with code fails closed
    expect(
      verifySignedRunCodeRecipe({ ...recipe, code: 'return "tampered";' }, signingKey),
    ).toEqual({ ok: false, reason: 'code-sha256-mismatch' });

    // Widening capabilities after signing fails closed
    expect(
      verifySignedRunCodeRecipe({ ...recipe, capabilities: ['status.read', 'work.read', 'files.read'] }, signingKey),
    ).toEqual({ ok: false, reason: 'signature-mismatch' });

    // Promoting unsafe mutation code is refused immediately
    expect(() =>
      promoteRunCodeToSignedRecipe({
        recipeId: 'rcp-bad',
        name: 'Bad',
        description: 'Tries spawn',
        code: 'return Bun.spawn(["id"]);',
        promotedBy: 'HAND-AGY-4',
        signingKey,
      }),
    ).toThrow(/read-only violation/);
  });
});
