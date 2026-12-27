// GOAL-CHECKLIST-CELL-ID-RENAME-PROOF — E1/U1 proof for CHECKLIST-CELL-ID-RENAME
// Drives the real release checklist CLI against an isolated ledger in `ctx.universeRoot`.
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
    id: 'GOAL-CHECKLIST-CELL-ID-RENAME-PROOF',
    title: 'E1/U1 proof: release checklist rename moves row, history, PR links, and predecessors atomically; old id answers renamed',
    async run(ctx) {
      const stateDir = join(ctx.universeRoot, 'state');
      mkdirSync(stateDir, { recursive: true });
      setElanousConfigDir(stateDir);
      try {
        // U1: seed a board with a cell whose id carries a fictional customer label + E1: predecessor of another cell + 2 merged PRs
        await runCli(['--version', '0.4.10', 'add', 'FICTIONAL-CUST-CELL', '대상 경로: src/cli/release-cli.ts', '--kind', 'ops', '--proof-universe', 'test', '--proof-command', 'bun test src/cli/release-cli.test.ts']);
        await runCli(['--version', '0.4.10', 'evidence', 'add', 'FICTIONAL-CUST-CELL', '#41001']);
        await runCli(['--version', '0.4.10', 'evidence', 'add', 'FICTIONAL-CUST-CELL', '#41002']);
        await runCli(['--version', '0.4.16', 'add', 'DOWNSTREAM-CELL', '대상 경로: src/cli/release-cli.ts', '--kind', 'ops', '--predecessor', 'FICTIONAL-CUST-CELL', '--proof-universe', 'test', '--proof-command', 'bun test src/cli/release-cli.test.ts']);
        await runCli(['--version', '0.4.16', 'add', 'EXISTING-CELL', '대상 경로: src/cli/release-cli.ts', '--kind', 'ops', '--proof-universe', 'test', '--proof-command', 'bun test src/cli/release-cli.test.ts']);

        // E1: rename onto an existing id is refused with nothing written
        let collisionRefused = false;
        try {
          await runCli(['--version', '0.4.10', 'rename', 'FICTIONAL-CUST-CELL', 'EXISTING-CELL']);
        } catch (err) {
          collisionRefused = /already exists/i.test(err instanceof Error ? err.message : String(err));
        }
        const before0410 = list('0.4.10', '', '0.4.27-dev.0', stateDir).items.map((i) => i.id);
        const beforePred = list('0.4.16', '', '0.4.27-dev.0', stateDir).items.find((i) => i.id === 'DOWNSTREAM-CELL')?.predecessors;
        if (!collisionRefused || !before0410.includes('FICTIONAL-CUST-CELL') || JSON.stringify(beforePred) !== JSON.stringify(['FICTIONAL-CUST-CELL'])) {
          return simWorldFailure('E1-collision-not-refused', `collisionRefused=${collisionRefused}`);
        }

        // E1 + U1: rename fictional customer cell to anonymous id, then read list, history, evidence
        const renameJson = JSON.parse(await runCli(['--version', '0.4.10', 'rename', 'FICTIONAL-CUST-CELL', 'ANON-CELL-01', '--json'])) as { ok: boolean };
        const listOut = JSON.parse(await runCli(['--version', '0.4.10', 'list', '--json'])) as { items: Array<{ id: string }> };
        const afterPred = list('0.4.16', '', '0.4.27-dev.0', stateDir).items.find((i) => i.id === 'DOWNSTREAM-CELL')?.predecessors;
        const newHistory = JSON.parse(await runCli(['--version', '0.4.10', 'history', 'ANON-CELL-01', '--json'])) as Array<{ field: string }>;
        const newEvidence = JSON.parse(await runCli(['--version', '0.4.10', 'evidence', 'ANON-CELL-01', '--json'])) as { id: string };
        const newPrRefs = details('ANON-CELL-01')?.evidence.map((e) => e.ref) ?? [];

        const newIdOk = renameJson.ok
          && JSON.stringify(listOut.items.map((i) => i.id)) === JSON.stringify(['ANON-CELL-01'])
          && JSON.stringify(afterPred) === JSON.stringify(['ANON-CELL-01'])
          && newHistory.some((h) => h.field === 'add')
          && newHistory.some((h) => h.field === 'evidence.add')
          && newHistory.some((h) => h.field === 'rename')
          && newEvidence.id === 'ANON-CELL-01'
          && JSON.stringify(newPrRefs) === JSON.stringify(['#41001', '#41002']);

        if (!newIdOk) {
          return simWorldFailure('E1-U1-new-id-incomplete', `list=${JSON.stringify(listOut.items.map((i) => i.id))} pred=${JSON.stringify(afterPred)} prRefs=${JSON.stringify(newPrRefs)}`);
        }

        const oldHistoryOut = await runCli(['--version', '0.4.10', 'history', 'FICTIONAL-CUST-CELL']);
        const oldEvidenceOut = JSON.parse(await runCli(['--version', '0.4.10', 'evidence', 'FICTIONAL-CUST-CELL', '--json'])) as { status?: string; renamedTo?: string; message?: string };
        if (!oldHistoryOut.includes('renamed → ANON-CELL-01') || oldEvidenceOut.status !== 'renamed' || oldEvidenceOut.renamedTo !== 'ANON-CELL-01') {
          return simWorldFailure('U1-old-id-not-renamed', `oldHistoryOut=${oldHistoryOut} oldEvidenceOut=${JSON.stringify(oldEvidenceOut)}`);
        }

        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 9 });
        return { ok: true };
      } finally {
        resetElanousConfigDir();
      }
    },
  },
];
