// CHECKLIST-CELL-ID-RENAME — eln release checklist rename moves row, history, PR links, and predecessors atomically; old id answers renamed
// Drives the real release checklist CLI (`registerReleaseCommands`) against an isolated ledger in `ctx.universeRoot`.
import { Command } from 'commander';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { registerReleaseCommands } from '../../../cli/release-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { details, list } from '../../../release-loop/feature-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function runCli(args: string[]): Promise<string> {
  const cmd = new Command();
  registerReleaseCommands(cmd);
  const out: string[] = [];
  const origLog = console.log;
  const origWrite = process.stdout.write.bind(process.stdout);
  console.log = (...parts: unknown[]) => { out.push(parts.map(String).join(' ')); };
  process.stdout.write = ((chunk: string | Uint8Array, encodingOrCb?: BufferEncoding | ((err?: Error | null) => void), cb?: (err?: Error | null) => void) => {
    out.push(String(chunk).trimEnd());
    const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
    if (typeof done === 'function') done();
    return true;
  }) as typeof process.stdout.write;
  try {
    await cmd.parseAsync(['release', 'checklist', ...args], { from: 'user' });
  } finally {
    console.log = origLog;
    process.stdout.write = origWrite;
  }
  return out.join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHECKLIST-CELL-ID-RENAME',
    title: 'eln release checklist rename moves row, history, PR links, and predecessors atomically; old id answers renamed',
    async run(ctx) {
      const stateDir = join(ctx.universeRoot, 'state');
      mkdirSync(stateDir, { recursive: true });
      setElanousConfigDir(stateDir);
      try {
        await runCli(['--version', '0.4.10', 'add', 'CUST-ALPHA-GATE', '대상 경로: src/cli/release-cli.ts', '--kind', 'ops', '--proof-universe', 'test', '--proof-command', 'bun test src/cli/release-cli.test.ts']);
        await runCli(['--version', '0.4.10', 'evidence', 'add', 'CUST-ALPHA-GATE', '#41001']);
        await runCli(['--version', '0.4.10', 'evidence', 'add', 'CUST-ALPHA-GATE', '#41002']);
        await runCli(['--version', '0.4.16', 'add', 'DOWNSTREAM-CELL', '대상 경로: src/cli/release-cli.ts', '--kind', 'ops', '--predecessor', 'CUST-ALPHA-GATE', '--proof-universe', 'test', '--proof-command', 'bun test src/cli/release-cli.test.ts']);
        await runCli(['--version', '0.4.16', 'add', 'EXISTING-TARGET', '대상 경로: src/cli/release-cli.ts', '--kind', 'ops', '--proof-universe', 'test', '--proof-command', 'bun test src/cli/release-cli.test.ts']);

        // 1. Collision check: renaming onto an existing ID on any board must be refused without changes.
        let collisionRefused = false;
        try {
          await runCli(['--version', '0.4.10', 'rename', 'CUST-ALPHA-GATE', 'EXISTING-TARGET']);
        } catch (err) {
          collisionRefused = /already exists/i.test(err instanceof Error ? err.message : String(err));
        }
        const before0410 = list('0.4.10', '', '0.4.27-dev.0', stateDir).items.map((i) => i.id);
        const beforePred = list('0.4.16', '', '0.4.27-dev.0', stateDir).items.find((i) => i.id === 'DOWNSTREAM-CELL')?.predecessors;
        if (!collisionRefused || !before0410.includes('CUST-ALPHA-GATE') || JSON.stringify(beforePred) !== JSON.stringify(['CUST-ALPHA-GATE'])) {
          ctx.recorder.event('rename-collision', { collisionRefused, before0410, beforePred });
          return simWorldFailure('collision-not-refused', `collisionRefused=${collisionRefused} before0410=${JSON.stringify(before0410)} beforePred=${JSON.stringify(beforePred)}`);
        }

        // 2. Atomic rename: row, history, PR links, and predecessors move together.
        const renameOut = JSON.parse(await runCli(['--version', '0.4.10', 'rename', 'CUST-ALPHA-GATE', 'ANON-GATE-01', '--json'])) as { ok: boolean; from: string; to: string; updatedPredecessors: number };
        const after0410 = list('0.4.10', '', '0.4.27-dev.0', stateDir).items.map((i) => i.id);
        const afterPred = list('0.4.16', '', '0.4.27-dev.0', stateDir).items.find((i) => i.id === 'DOWNSTREAM-CELL')?.predecessors;
        const newHistory = JSON.parse(await runCli(['--version', '0.4.10', 'history', 'ANON-GATE-01', '--json'])) as Array<{ field: string }>;
        const newDetails = details('ANON-GATE-01');
        const newPrRefs = newDetails?.evidence.map((e) => e.ref) ?? [];

        const movedOk = renameOut.ok
          && JSON.stringify(after0410) === JSON.stringify(['ANON-GATE-01'])
          && JSON.stringify(afterPred) === JSON.stringify(['ANON-GATE-01'])
          && newHistory.some((h) => h.field === 'add')
          && newHistory.some((h) => h.field === 'evidence.add')
          && newHistory.some((h) => h.field === 'rename')
          && JSON.stringify(newPrRefs) === JSON.stringify(['#41001', '#41002']);

        if (!movedOk) {
          ctx.recorder.event('rename-move-failed', { renameOut, after0410, afterPred, newPrRefs });
          return simWorldFailure('rename-move-failed', `after0410=${JSON.stringify(after0410)} afterPred=${JSON.stringify(afterPred)} prRefs=${JSON.stringify(newPrRefs)}`);
        }

        // 3. Old ID lookups (history & evidence) report renamed -> new ID.
        const oldHistoryOut = await runCli(['--version', '0.4.10', 'history', 'CUST-ALPHA-GATE']);
        const oldEvidenceOut = JSON.parse(await runCli(['--version', '0.4.10', 'evidence', 'CUST-ALPHA-GATE', '--json'])) as { status?: string; renamedTo?: string; message?: string };
        const oldLookupOk = oldHistoryOut.includes('renamed → ANON-GATE-01')
          && oldEvidenceOut.status === 'renamed'
          && oldEvidenceOut.renamedTo === 'ANON-GATE-01'
          && Boolean(oldEvidenceOut.message?.includes('renamed → ANON-GATE-01'));

        if (!oldLookupOk) {
          ctx.recorder.event('old-lookup-failed', { oldHistoryOut, oldEvidenceOut });
          return simWorldFailure('old-lookup-failed', `oldHistoryOut=${oldHistoryOut} oldEvidenceOut=${JSON.stringify(oldEvidenceOut)}`);
        }

        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 8 });
        return { ok: true };
      } finally {
        resetElanousConfigDir();
      }
    },
  },
];
