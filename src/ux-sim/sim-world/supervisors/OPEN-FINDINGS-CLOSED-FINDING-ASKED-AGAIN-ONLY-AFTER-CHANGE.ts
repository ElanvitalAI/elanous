import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordCellProofs } from '../../../kit/cell-proof/door.js';
import { readProofRecords, type GoneFindings } from '../../../kit/cell-proof/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-FINDING-ASKED-AGAIN-ONLY-AFTER-CHANGE',
  title: 'A standard merge landing and a later repair record their provenance',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), root = join(ctx.universeRoot, 'store');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q'); git('config', 'user.email', 'scene@example.invalid'); git('config', 'user.name', 'Scene');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const file = join(repo, 'src', 'repair.ts');
    writeFileSync(file, 'export const repair = false;\n'); git('add', '.'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature'); writeFileSync(join(repo, 'src', 'feature.ts'), 'export const feature = true;\n');
    git('add', '.'); git('commit', '-qm', 'feature'); const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-'); git('merge', '--no-ff', '-qm', 'Merge pull request #123 from topic/feature', head);
    writeFileSync(file, 'export const repair = true;\n'); git('add', '.'); git('commit', '-qm', 'Repair finding (#124)');
    const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    const ports = { repo, root, now: () => new Date('2026-01-01T00:00:00Z'), cell: () => undefined, register: () => {}, onBoard: () => false };
    const says = (conversation: string) => ({ brain: 'reader', conversation, now: 'gone' as const, file: 'src/repair.ts', line: 'export const repair = true;', why: 'repaired' });
    const row: GoneFindings = { v: 1, kind: 'gone', pr: 123, head, main, findings: [{ text: 'repair.ts has a defect', readers: [says('one'), says('two')] }] };
    const answer = recordCellProofs([row], ports)[0];
    const records = readProofRecords(root), stored = records[0];
    if (!answer?.stored || stored?.kind !== 'gone' || stored.findings[0]?.readers.some(r => r.brought?.pr !== 124 || r.brought.commit !== main))
      return simWorldFailure(JSON.stringify({ answer, stored }), 'The later landing was not recorded for both readers');
    const damaged = { ...row, findings: [{ ...row.findings[0]!, readers: [says('one'), { ...says('two'), line: 'missing line' }] }] };
    const refused = recordCellProofs([damaged], ports)[0];
    if (!refused || refused.stored || !refused.why.includes('not on main') || readProofRecords(root).length !== 1)
      return simWorldFailure(JSON.stringify(refused), 'A missing quoted line must be refused without writing');
    return { ok: true };
  },
}];
