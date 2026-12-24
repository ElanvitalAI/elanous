import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const files = ['src/auth/a.ts', 'src/auth/b.ts'];
test('a missing file is rejected before the decision is recorded', async () => {
  const root = mkdtempSync(join(tmpdir(), 'approval-gap-'));
  try {
    const ledger = new DecisionLedger({ stateDir: root });
    const card = ledger.raise({ title: 'Install', category: 'scope', raisedBy: { agent: 'OP' },
      scqa: { s: 'Pending operations range abc..def', c: 'security files' },
      options: [{ key: 'a', label: 'Install', consequence: 'Install' }, { key: 'b', label: 'Reject', consequence: 'Hold' }],
      recommendation: { option: 'b', why: 'Security' },
      pendingQuestion: `Files to read before an approval: ${files.join(', ')}`,
      answerCheck: { kind: 'council-approval', option: 'a', files },
    } as Parameters<DecisionLedger['raise']>[0]);
    const run = (args: string[]) => simCli(['decisions', ...args], { mode: 'spawn', stateRoot: root, allowPaths: [['decisions']] });
    const shown = await run(['show', card.id]);
    expect(shown.exitCode).toBe(0);
    for (const file of files) expect(shown.stdout).toContain(file);
    const rejected = await run(['decide', card.id, 'a', '--auto', '--agent', 'OP', '--delegation', 'test', '--note', files[0]!]);
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr).toContain(files[1]!);
    expect(ledger.show(card.id).status).toBe('open');
    const accepted = await run(['decide', card.id, 'a', '--auto', '--agent', 'OP', '--delegation', 'test', '--note', files.join(' ')]);
    expect(accepted.exitCode).toBe(0);
    expect(ledger.show(card.id).status).toBe('decided');
    const rejectCard = ledger.raise({ ...card, title: 'Hold install', answerCheck: { kind: 'council-approval', option: 'a', files } });
    const hold = await run(['decide', rejectCard.id, 'b', '--auto', '--agent', 'OP', '--delegation', 'test']);
    expect(hold.exitCode).toBe(0);
    expect(ledger.show(rejectCard.id).choice).toBe('b');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
