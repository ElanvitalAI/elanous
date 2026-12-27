// PROMISE-KEPT-OFFICE-ROLLOUT-MANUAL — Office rollout manual, ENTRY-MAP link, privacy lint, and CLI-help check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { officeDocTimeoutMs, officeManual } from '../../../../scripts/office-rollout-doc-check.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

function runShippedDocCheck(args: string[]) {
  return spawnSync('bun', ['scripts/office-rollout-doc-check.ts', ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: officeDocTimeoutMs,
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-OFFICE-ROLLOUT-MANUAL',
    title: 'Office rollout manual, ENTRY-MAP link, privacy lint, and CLI-help check',
    async run(ctx) {
      const manualPath = resolve(root, officeManual);
      const manual = readFileSync(manualPath, 'utf8');
      const entryMap = readFileSync(resolve(root, 'docs/handbook/ENTRY-MAP-2026-10-15.md'), 'utf8');

      // 1. Generic manual exists and covers prepare -> run -> progress -> retry -> receipt.
      for (const section of [
        '### Prepare JEA endpoint',
        '### Prepare org vault and targets file',
        '### Run',
        '### Read progress',
        '### Retry',
        '### Receipt',
      ]) {
        assert(manual.includes(section), `Manual must contain section: ${section}`);
      }

      // 2. ENTRY-MAP links to the generic manual.
      assert(entryMap.includes('../manual/MANUAL-office-rollout.md'), 'ENTRY-MAP must link the manual');

      // 3. Shipped CLI entry validates the default manual cleanly against real CLI help.
      const cleanRun = runShippedDocCheck([]);
      assert.equal(cleanRun.status, 0, `Expected default doc-check exit 0, got ${cleanRun.status}: ${cleanRun.stderr}`);
      const cleanOut = JSON.parse(cleanRun.stdout) as { ok: boolean; findings: Array<{ kind: string }> };
      assert.equal(cleanOut.ok, true);
      assert.deepEqual(cleanOut.findings, []);

      // 4. Shipped CLI entry rejects customer-identifying literals and prose names, redacting output.
      const scratchDir = join(ctx.universeRoot, `seed-${ctx.seed}`);
      mkdirSync(scratchDir, { recursive: true });
      const literalPath = join(scratchDir, 'private-literal.md');
      writeFileSync(literalPath, `${manual}\nCustomer: Synthetic Fixture\nHostname: synthetic.invalid\n`);
      const literalRun = runShippedDocCheck([literalPath]);
      assert.equal(literalRun.status, 1);
      const literalOut = JSON.parse(literalRun.stdout) as { ok: boolean; findings: Array<{ kind: string }> };
      assert.equal(literalOut.ok, false);
      assert.deepEqual(literalOut.findings.map(f => f.kind), ['private-literal', 'private-literal']);
      assert(!literalRun.stdout.includes('Synthetic Fixture'), 'Rejected customer text must not leak');

      const prosePath = join(scratchDir, 'prose-customer.md');
      writeFileSync(prosePath, `${manual}\nSee customer Acme for details.\n`);
      const proseRun = runShippedDocCheck([prosePath]);
      assert.equal(proseRun.status, 1);
      const proseOut = JSON.parse(proseRun.stdout) as { ok: boolean; findings: Array<{ kind: string }> };
      assert.equal(proseOut.ok, false);
      assert.deepEqual(proseOut.findings.map(f => f.kind), ['private-literal']);

      // 5. Shipped CLI entry does not silently skip fenced or inline `elanous --nonsense`.
      const nonsensePath = join(scratchDir, 'nonsense-flag.md');
      writeFileSync(nonsensePath, `${manual}\n\`\`\`sh\nelanous --nonsense\n\`\`\`\n`);
      const nonsenseRun = runShippedDocCheck([nonsensePath]);
      assert.equal(nonsenseRun.status, 1, 'elanous --nonsense must not be silently skipped');
      const nonsenseOut = JSON.parse(nonsenseRun.stdout) as { ok: boolean; findings: Array<{ kind: string }> };
      assert.equal(nonsenseOut.ok, false);
      assert.deepEqual(nonsenseOut.findings.map(f => f.kind), ['unknown-command']);

      // 6. Shipped CLI entry rejects unknown subcommand/command against CLI help.
      const unknownPath = join(scratchDir, 'unknown-command.md');
      writeFileSync(unknownPath, `${manual}\n\`\`\`sh\nelanous synthetic-missing-office-command --json\n\`\`\`\n`);
      const unknownRun = runShippedDocCheck([unknownPath]);
      assert.equal(unknownRun.status, 1);
      const unknownOut = JSON.parse(unknownRun.stdout) as { ok: boolean; findings: Array<{ kind: string }> };
      assert.equal(unknownOut.ok, false);
      assert.deepEqual(unknownOut.findings.map(f => f.kind), ['unknown-command']);

      ctx.recorder.event('desktop.office-rollout.promise-kept', {
        seed: ctx.seed,
        cleanFindings: cleanOut.findings.length,
        checkedCases: 6,
      });
      ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, hints: 0, calls: 5 });
      return { ok: true };
    },
  },
];
