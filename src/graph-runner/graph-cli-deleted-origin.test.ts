import { describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerGraphCommands } from './graph-cli.js';
import { rememberUnit } from './graph-cli-owner.js';
import { readGraphRun } from './runner.js';

function makeWorkspace(): string {
  return mkdtempSync(join(tmpdir(), 'graph-cli-deleted-origin-'));
}

async function runCli(
  args: string[],
  opts: {
    root: string;
    owner?: string;
    hasSession?: boolean;
  },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const program = new Command();
  program.exitOverride();
  registerGraphCommands(program, {
    root: opts.root,
    processStartMs: () => null,
    ownerDeps: {
      readSession: () =>
        opts.hasSession === false
          ? undefined
          : { nexusUrl: 'https://example.invalid', sessionToken: 'synthetic-token' },
      resolveOwner: async () => (opts.owner ? { id: opts.owner } : undefined),
    },
  });

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const origStdoutWrite = process.stdout.write.bind(process.stdout);
  const origStderrWrite = process.stderr.write.bind(process.stderr);
  const origLog = console.log;
  const origError = console.error;
  const prevExit = process.exitCode;
  process.exitCode = 0;

  process.stdout.write = ((
    chunk: string | Uint8Array,
    encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ) => {
    stdoutChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
    done?.(null);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((
    chunk: string | Uint8Array,
    encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ) => {
    stderrChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
    done?.(null);
    return true;
  }) as typeof process.stderr.write;
  console.log = (...items: unknown[]) => {
    stdoutChunks.push(items.map(String).join(' ') + '\n');
  };
  console.error = (...items: unknown[]) => {
    stderrChunks.push(items.map(String).join(' ') + '\n');
  };

  try {
    await program.parseAsync(['graph', ...args], { from: 'user' });
  } finally {
    process.stdout.write = origStdoutWrite;
    process.stderr.write = origStderrWrite;
    console.log = origLog;
    console.error = origError;
  }

  const exitCode = typeof process.exitCode === 'number' ? process.exitCode : 0;
  process.exitCode = prevExit ?? 0;
  return {
    exitCode,
    stdout: stdoutChunks.join(''),
    stderr: stderrChunks.join(''),
  };
}

describe('graph-cli deleted-origin snapshot approval', () => {
  test('approves and resumes a deleted-origin non-remember snapshot even when pending.memoryItemId is set', async () => {
    const dir = makeWorkspace();
    try {
      const root = join(dir, 'state');
      writeFileSync(join(dir, 'recipes.yaml'), '{}\n', 'utf8');
      const graphFile = join(dir, 'non-remember-snapshot.yaml');
      writeFileSync(join(dir, 'recipes.yaml'), '{}\n', 'utf8');
      writeFileSync(
        graphFile,
        [
          'graph_id: deleted-origin-test',
          'version: 1',
          'entry_node: ask',
          'terminal_nodes: [done, failed]',
          'nodes:',
          '  - node_id: ask',
          '    kind: hitl',
          '    recipe: none',
          '    max_visits: 1',
          '    hitl:',
          '      options:',
          '        - key: approve',
          '          exit: ok',
          '        - key: reject',
          '          exit: reject',
          '          default: true',
          '  - node_id: done',
          '    kind: gate',
          '    recipe: none',
          '    max_visits: 1',
          '  - node_id: failed',
          '    kind: gate',
          '    recipe: none',
          '    max_visits: 1',
          'edges:',
          '  - from: ask',
          '    on: outcome',
          '    map:',
          '      ok: done',
          '      reject: failed',
          '',
        ].join('\n'),
        'utf8',
      );

      const start = await runCli(['run', graphFile, '--json'], { root });
      expect({ exitCode: start.exitCode, stderr: start.stderr }).toEqual({ exitCode: 0, stderr: '' });
      const started = JSON.parse(start.stdout) as { runId: string; status: string; statePath: string };
      expect(started.status).toBe('awaiting-approval');

      // Simulate a checkpoint that also carries pending.memoryItemId (without memoryIdentity)
      const saved = readGraphRun('deleted-origin-test', started.runId, root);
      saved.pending = {
        ...saved.pending!,
        memoryItemId: 'mem-item-non-remember-1',
      };
      writeFileSync(saved.statePath, JSON.stringify(saved, null, 2), 'utf8');

      // Delete the original graph file after the snapshot was saved
      rmSync(graphFile);
      expect(existsSync(graphFile)).toBe(false);

      // Approving must not throw ENOENT on isRememberUnit(saved.graphPath) or runFile(state.graphPath)
      const approved = await runCli(['approve', 'deleted-origin-test', started.runId, '--by', 'reviewer'], { root });
      expect(approved.exitCode).toBe(0);
      expect(approved.stderr).not.toContain('ENOENT');
      expect(approved.stdout).toContain(`deleted-origin-test ${started.runId}: approved`);

      const final = readGraphRun('deleted-origin-test', started.runId, root);
      expect(final.status).toBe('done');
      expect(final.pending).toBeUndefined();
      expect(JSON.parse(String(final.nodes[0]?.output ?? '{}'))).toMatchObject({ outcome: 'ok', decidedBy: 'reviewer' });
      expect(final.path).toEqual(['ask', 'done']);

      // Repeated approval after completion must fail, not succeed
      const repeated = await runCli(['approve', 'deleted-origin-test', started.runId, '--by', 'reviewer'], { root });
      expect(repeated.exitCode).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('retains remember-unit and owner checks for remember runs and deleted-origin runs with memoryIdentity', async () => {
    const dir = makeWorkspace();
    try {
      const root = join(dir, 'state');
      const start = await runCli(
        ['lesson', 'receipt.deleted.origin', '--text', 'Verify receipt before retry', '--json'],
        { root, owner: 'owner-1' },
      );
      expect(start.exitCode).toBe(0);
      const started = JSON.parse(start.stdout) as { runId: string; status: string };
      expect(started.status).toBe('awaiting-approval');

      // Wrong owner cannot approve
      const wrongApprove = await runCli(
        ['approve', 'verb-remember', started.runId, '--by', 'owner-1'],
        { root, owner: 'intruder-2' },
      );
      expect(wrongApprove.exitCode).toBe(1);
      expect(wrongApprove.stderr).toContain('Only the verified lesson owner can decide this approval');
      expect(readGraphRun('verb-remember', started.runId, root).pending?.decision).toBeUndefined();

      // Even if a remember run's graphPath were missing on disk, memoryIdentity still enforces owner check
      const saved = readGraphRun('verb-remember', started.runId, root);
      const originalGraphPath = saved.graphPath;
      saved.graphPath = join(dir, 'deleted-remember.yaml');
      writeFileSync(saved.statePath, JSON.stringify(saved, null, 2), 'utf8');

      const wrongApproveDeletedPath = await runCli(
        ['approve', 'verb-remember', started.runId, '--by', 'owner-1'],
        { root, owner: 'intruder-2' },
      );
      expect(wrongApproveDeletedPath.exitCode).toBe(1);
      expect(wrongApproveDeletedPath.stderr).toContain('Only the verified lesson owner can decide this approval');

      // Restore real rememberUnit path and approve with real owner
      saved.graphPath = originalGraphPath ?? rememberUnit;
      writeFileSync(saved.statePath, JSON.stringify(saved, null, 2), 'utf8');

      const rightApprove = await runCli(
        ['approve', 'verb-remember', started.runId],
        { root, owner: 'owner-1' },
      );
      expect(rightApprove.exitCode).toBe(0);
      expect(rightApprove.stdout).toContain(`verb-remember ${started.runId}: approved`);
      const final = readGraphRun('verb-remember', started.runId, root);
      expect(final.status).toBe('done');
      expect(final.pending).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  test('fails when both origin graph and snapshot are missing', async () => {
    const dir = makeWorkspace();
    try {
      const root = join(dir, 'state');
      writeFileSync(join(dir, 'recipes.yaml'), '{}\n', 'utf8');
      const graphFile = join(dir, 'missing-both.yaml');
      writeFileSync(join(dir, 'recipes.yaml'), '{}\n', 'utf8');
      writeFileSync(
        graphFile,
        [
          'graph_id: missing-both-test',
          'version: 1',
          'entry_node: ask',
          'terminal_nodes: [done, failed]',
          'nodes:',
          '  - node_id: ask',
          '    kind: hitl',
          '    recipe: none',
          '    max_visits: 1',
          '    hitl:',
          '      options:',
          '        - key: approve',
          '          exit: ok',
          '        - key: reject',
          '          exit: reject',
          '          default: true',
          '  - node_id: done',
          '    kind: gate',
          '    recipe: none',
          '    max_visits: 1',
          '  - node_id: failed',
          '    kind: gate',
          '    recipe: none',
          '    max_visits: 1',
          'edges:',
          '  - from: ask',
          '    on: outcome',
          '    map:',
          '      ok: done',
          '      reject: failed',
          '',
        ].join('\n'),
        'utf8',
      );

      const start = await runCli(['run', graphFile, '--json'], { root });
      expect({ exitCode: start.exitCode, stderr: start.stderr }).toEqual({ exitCode: 0, stderr: '' });
      const started = JSON.parse(start.stdout) as { runId: string; statePath: string };
      rmSync(graphFile);
      rmSync(`${started.statePath}.graph`, { recursive: true, force: true });

      const approved = await runCli(['approve', 'missing-both-test', started.runId], { root });
      expect(approved.exitCode).toBe(1);
      expect(approved.stderr).toContain('ENOENT');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
