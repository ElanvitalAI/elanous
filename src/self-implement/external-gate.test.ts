import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultSeams } from './seams.js';
import { prBody } from './orchestrator.js';

test('external repository gate refuses missing checks and records actual command results', async () => {
  const root = mkdtempSync(join(tmpdir(), 'external-gate-'));
  try {
    const gate = defaultSeams({ repoRoot: root }).gate;
    expect(await gate(root)).toMatchObject({ passed: false, testStepExecuted: false, log: 'External repository: no test command detected; checks were not run.' });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }));
    const pass = await gate(root);
    expect(pass).toMatchObject({ passed: true, testStepExecuted: true });
    expect(pass.log).toContain('[test] PASS npm test — exit 0');
    expect(prBody('Fix issue', 'Implemented', pass.log)).toContain('- npm test: test=PASS · exit 0');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(2)"' } }));
    const fail = await gate(root);
    expect(fail).toMatchObject({ passed: false, testStepExecuted: true });
    expect(fail.log).toContain('[test] FAIL npm test — exit 2');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('manifestless external targets stay unmeasured and can proceed to review', async () => {
  const root = mkdtempSync(join(tmpdir(), 'external-skip-'));
  try {
    for (const options of [{ repoRoot: root }, { targetKind: 'non-git-dir' as const }]) {
      const gate = defaultSeams(options).gate;
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await gate(root)).toMatchObject({ passed: false, skippedNoTestCommand: true, testStepExecuted: false, log: 'External repository: no test command detected; checks were not run.' });
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
