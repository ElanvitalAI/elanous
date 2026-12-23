// CHECKLIST-CONTRACT-AMEND (12-18) — `release checklist set <id> --contract <file>` at the real CLI entrance: a registered contract
// is amended in place only with --reason, the history keeps one «계약 개정 rev N» row, and the help names the door (never rm → add).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownContract, withChecklistProof } from '../../test/helpers/checklist-proof.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { CONTRACT_REV_FIELD, listChecklist } from '../release-loop/checklist.js';
import { simCli } from '../ux-sim/in-process-cli.js';

/** The real entry (bin/elanous.mjs · light-lane route release-set) through the one test CLI door, in a process. */
async function cli(root: string, ...args: string[]) {
  return simCli(['--config-dir', root, 'release', 'checklist', ...withChecklistProof(args)], { mode: 'spawn', allowPaths: [['release', 'checklist']], env: { ELANOUS_TRACK: 'OP' } });
}

describe('release checklist set --contract (CHECKLIST-CONTRACT-AMEND)', () => {
  test('amends a registered contract in place with a reason · refuses without one · help names the door', async () => {
    const root = mkdtempSync(join(tmpdir(), 'contract-amend-cli-'));
    setElanousConfigDir(root);
    try {
      const V = '9.9.19';
      expect((await cli(root, 'add', 'AMEND-CLI', 'Registered cell', '--version', V, '--owner', 'TC')).exitCode).toBe(0);
      expect((await cli(root, 'set', 'AMEND-CLI', '--evidence', 'PR #1 landed', '--version', V)).exitCode).toBe(0);
      const amended = readFileSync(ownContract('AMEND-CLI'), 'utf8').replace(
        '\nsim:',
        '\n  - id: C2\n    claim: The other direction is proved too\n    security4: none\n    proof: { kind: sim, ref: supervisors/CHECKLIST-TEST-FIXTURE, status: new }\nsim:',
      );
      const file = join(root, 'amended.yaml');
      writeFileSync(file, amended);

      const noReason = await cli(root, 'set', 'AMEND-CLI', '--contract', file, '--version', V);
      expect(noReason.exitCode).not.toBe(0);
      expect(noReason.stderr).toContain('계약 개정은 사유가 필요하다');
      expect(listChecklist(V).items.find((row) => row.id === 'AMEND-CLI')?.contract?.core.map((row) => row.id)).toEqual(['C1']);

      const ok = await cli(root, 'set', 'AMEND-CLI', '--contract', file, '--reason', 'review: one direction only', '--version', V);
      expect(ok.exitCode).toBe(0);
      expect(ok.stderr).toContain('계약 개정 rev 2 · core +C2');
      const board = listChecklist(V);
      const item = board.items.find((row) => row.id === 'AMEND-CLI')!;
      expect(item.contract?.core.map((row) => row.id)).toEqual(['C1', 'C2']);
      expect(item.owner).toBe('TC');
      expect(item.evidence).toBe('PR #1 landed');
      const rev = board.history.filter((row) => row.id === 'AMEND-CLI' && row.field === CONTRACT_REV_FIELD);
      expect(rev.map((row) => row.reason)).toEqual(['계약 개정 rev 2 · core +C2 · by OP · 사유: review: one direction only']);

      // the cell's own first edge and event have a door that asks for a checker; nothing is written here
      const { edges, universe } = item.contract!;
      for (const [from, to, what] of [[edges[0]!.case, 'An easier edge', 'first edge'], [universe![0]!.event, 'An easier event', 'first event']] as const) {
        expect(amended).toContain(from);
        writeFileSync(file, amended.replace(from, to));
        const easier = await cli(root, 'set', 'AMEND-CLI', '--contract', file, '--reason', 'easier', '--version', V);
        expect(easier.exitCode).not.toBe(0);
        expect(easier.stderr).toContain(`cannot change the ${what}`);
        expect(easier.stderr).toContain('release checklist rows AMEND-CLI');
        expect(listChecklist(V).items.find((row) => row.id === 'AMEND-CLI')?.contract).toEqual(item.contract);
      }

      const help = await cli(root, 'set', '--help');
      expect(help.stdout.replace(/\s+/g, ' ')).toContain('rm → add 로 다시 만들지 말 것');
    } finally {
      resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});
