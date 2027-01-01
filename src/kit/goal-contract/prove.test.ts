import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readReceiptRows } from '../receipt/index.js';
import { contractDocumentBlock, type GoalContract } from './index.js';
import { runProveImpl } from './prove.js';

let root = '';
let repo = '';
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'prove-impl-test-'));
  repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('init', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'base\n');
  git('add', 'a.txt');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--no-verify', '-m', 'init');
  writeFileSync(join(repo, 'b.ts'), 'export const x = 1;\n');
  git('add', 'b.ts');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--no-verify', '-m', 'change');
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const baseContract = (overrides?: Partial<GoalContract>): GoalContract => ({
  contract: 'goal-contract@1',
  goal: 'PROVE-TEST',
  core: [{ id: 'C1', claim: 'Core claim', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/CORE', status: 'exists' } }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Pinned edge', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/EDGE', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Synthetic event', proof: { kind: 'synthetic', ref: 'bun test', status: 'exists' } }],
  ...overrides,
});

describe('prove-impl@1', () => {
  test('red core returns implement and records red proof receipt', async () => {
    const ledgerPath = join(root, 'ledger-core.jsonl');
    const goalFile = join(repo, 'GOAL-CORE.md');
    writeFileSync(goalFile, `# GOAL\n\n${contractDocumentBlock(baseContract())}\n`);
    const res = await runProveImpl({
      goalFile,
      cwd: repo,
      ledgerPath,
      ports: { runProof: async (p) => ({ ok: p.ref !== 'supervisors/CORE', reason: 'core red' }) },
    });
    expect(res.outcome).toBe('implement');
    expect(res.ok).toBe(false);
    expect(res.odi).toMatch(/^[a-f0-9]{40}$/);
    const rows = readReceiptRows<Record<string, unknown>>(ledgerPath);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'proof', odi: res.odi, status: 'red' });
  });

  test('red expect=fixed edge returns implement', async () => {
    const ledgerPath = join(root, 'ledger-fixed.jsonl');
    const goalFile = join(repo, 'GOAL-FIXED.md');
    const contract = baseContract({
      edges: [{ id: 'E1', case: 'Fixed edge', expect: 'fixed', proof: { kind: 'sim', ref: 'supervisors/EDGE', status: 'exists' } }],
    });
    writeFileSync(goalFile, `# GOAL\n\n${contractDocumentBlock(contract)}\n`);
    const res = await runProveImpl({
      goalFile,
      cwd: repo,
      ledgerPath,
      ports: {
        measureIdentity: () => ({ ok: true, odi: 'a'.repeat(40), head: 'b'.repeat(40) }),
        runProof: async (p) => ({ ok: p.ref !== 'supervisors/EDGE', reason: 'fixed edge red' }),
      },
    });
    expect(res.outcome).toBe('implement');
    expect(res.ok).toBe(false);
  });

  test('red expect=pinned edge is fixed by scene-author and reuses receipt on same ownDiffId', async () => {
    const ledgerPath = join(root, 'ledger-pinned.jsonl');
    const goalFile = join(repo, 'GOAL-PINNED.md');
    writeFileSync(goalFile, `# GOAL\n\n${contractDocumentBlock(baseContract())}\n`);
    let edgeFixed = false;
    let runCount = 0;
    const ports = {
      measureIdentity: () => ({ ok: true as const, odi: 'c'.repeat(40), head: 'd'.repeat(40) }),
      runTriage: async () => ({ outcome: 'ready' as const, predicted: [], inContract: [], newEdges: [], newCore: [], postLand: [], section: '', goalFileAmended: false }),
      runProof: async (p: { ref: string }) => {
        runCount += 1;
        if (p.ref === 'supervisors/EDGE' && !edgeFixed) return { ok: false, reason: 'pinned edge needs pin' };
        return { ok: true };
      },
      authorScene: async ({ mode }: { mode: 'new' | 'pin-fix' }) => {
        if (mode === 'pin-fix') edgeFixed = true;
        return { ok: true };
      },
    };

    const first = await runProveImpl({ goalFile, cwd: repo, ledgerPath, ports });
    expect(first.outcome).toBe('ready');
    expect(first.ok).toBe(true);
    expect(first.pinnedFixed).toBe(1);
    expect(first.reused).toBe(false);
    expect(runCount).toBe(4); // C1, E1(red) -> pin-fix -> C1, E1(pass)

    const second = await runProveImpl({ goalFile, cwd: repo, ledgerPath, ports });
    expect(second.outcome).toBe('ready');
    expect(second.reused).toBe(true);
    expect(second.odi).toBe(first.odi);
    expect(runCount).toBe(4); // Same ownDiffId is NOT re-proved
  });

  test('refuses missing goal file and invalid contract with zero state change', async () => {
    const ledgerPath = join(root, 'ledger-missing.jsonl');
    const missing = await runProveImpl({ goalFile: join(repo, 'NOPE.md'), cwd: repo, ledgerPath });
    expect(missing.outcome).toBe('failed');
    expect(missing.ok).toBe(false);
    expect(missing.reason).toContain('not found');
    expect(existsSync(ledgerPath)).toBe(false);

    const badGoal = join(repo, 'BAD.md');
    writeFileSync(badGoal, '# No contract here\n');
    const invalid = await runProveImpl({ goalFile: badGoal, cwd: repo, ledgerPath });
    expect(invalid.outcome).toBe('failed');
    expect(invalid.ok).toBe(false);
    expect(existsSync(ledgerPath)).toBe(false);
  });
});
