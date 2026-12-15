import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listHostFactsAcceptanceScenarios } from '../../src/ux-sim/sim-world/machine-infra/host-facts-scenarios.js';
import type { SimKitReceipt } from '../../src/ux-sim/simkit/receipt.js';
import { recordRailVerification, runRailVerificationCommand, type RawResult } from './rail-verification-evidence.js';

const extraTests: Record<string, string[]> = {
  'HOSTFACTS-ROUTED': ['src/kit/resource-facts/resource-facts.test.ts'],
  'HOSTFACTS-MAINT-RESERVED': ['src/guardian-agent/maintenance.test.ts'],
  'HOSTFACTS-LEDGER-FAULT': ['src/kit/resource-facts/resource-facts.test.ts'],
  'HOSTFACTS-ON-CHANGE': [],
};

const readResult = (file: string) => readFileSync(file, 'utf8');

// Bun prints the banner before test discovery. Only its completed summary proves tests ran.
function focusedPassed(result: RawResult): boolean {
  const summary = result.stderr + '\n' + result.stdout;
  return /^\s*[1-9]\d* pass\s*$/m.test(summary) && /^\s*0 fail\s*$/m.test(summary)
    && /^Ran [1-9]\d* tests? across [1-9]\d* files?\./m.test(summary);
}

export function recordHostFactsVerification(
  output: string,
  run: (argv: readonly string[]) => RawResult,
  read = readResult,
) {
  const records = listHostFactsAcceptanceScenarios().map(({ id, simRef }) => {
    const { head, focusedTest, simKit } = recordRailVerification({
      scenarios: [id],
      focusedTest: ['bun', 'test', 'src/guardian-agent/host-facts.test.ts', ...extraTests[id]!],
      simKit: ['bun', 'run', 'src/index.ts', 'sim', 'run', simRef],
    }, run);
    const path = /^\s*receipt (.+)$/m.exec(simKit.stdout)?.[1]?.trim();
    const receipt: SimKitReceipt | null = path ? JSON.parse(read(path)) : null;
    const ok = [focusedTest, simKit].every(result => result.status === 0 && !result.error
      && typeof result.stdout === 'string' && typeof result.stderr === 'string'
      && (result.stdout.trim() !== '' || result.stderr.trim() !== ''))
      && focusedPassed(focusedTest)
      && receipt?.schema === 'simkit-receipt@1' && receipt.sourceHead === head && receipt.ref === simRef
      && receipt.verdict === 'green' && receipt.engine === 'both' && receipt.runs.length === 5
      && [1, 2, 3, 4, 5].every(seed => receipt.runs.some(row => row.seed === seed && row.scene === id
        && row.ok && row.status === 'pass' && row.verdicts.legacy === 'pass' && row.verdicts.graph === 'pass'));
    return { head, scenario: id, focusedTest, simKit, receipt, ok };
  });
  const head = records[0]?.head;
  if (!head || records.some(row => row.head !== head)) throw new Error('Inconsistent implementation HEAD');
  const verdict = records.every(row => row.ok) ? 'PASS' : 'FAIL';
  const data = JSON.stringify({
    schema: 2, cell: 'RAIL-HOSTS-FROM-WORLD-FACTS-4-2', head, bunVersion: Bun.version,
    verdict, records,
  }, null, 2) + '\n';

  // Publish only after the entire staged file can be read back unchanged.
  const staged = output + '.' + crypto.randomUUID() + '.tmp';
  try {
    writeFileSync(staged, data, { flag: 'wx' });
    if (read(staged) !== data) throw new Error('Evidence read-back mismatch');
    renameSync(staged, output);
    return verdict;
  } catch (error) {
    try { rmSync(staged, { force: true }); } catch { /* Keep the original I/O error. */ }
    throw error;
  }
}

if (import.meta.main) {
  const output = join('docs/evidence', 'rail-hosts-from-world-facts-4-2.json');
  const verdict = recordHostFactsVerification(output, argv => runRailVerificationCommand(process.cwd(), argv));
  console.log(verdict, output);
  if (verdict !== 'PASS') process.exitCode = 1;
}
