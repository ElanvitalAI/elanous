import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordHostFactsVerification } from '../../../../scripts/ops/record-host-facts-verification.js';
import type { SimWorldScenario } from '../types.js';

// Only the command boundary is simulated. Receipts and the final record use real files.
export const focusedOutput = 'focused diagnostics\n 1 pass\n 0 fail\nRan 1 test across 1 file. [1ms]\n';
export function simulateHostFactsCommand(dir: string, argv: readonly string[]) {
  const head = 'b'.repeat(40);
  const result = { status: 0, stdout: '', stderr: '' };
  if (argv[0] === 'git') return { ...result, stdout: argv[1] === 'rev-parse' ? head : '' };
  if (argv[1] === 'test') return { ...result, stderr: focusedOutput };
  const ref = argv.at(-1)!;
  const scene = ref.split('/')[1]!;
  const path = join(dir, scene + '.json');
  writeFileSync(path, JSON.stringify({
    schema: 'simkit-receipt@1', sourceHead: head, ref, engine: 'both', verdict: 'green',
    runs: [1, 2, 3, 4, 5].map(seed => ({ seed, scene, status: 'pass', ok: true, verdicts: { legacy: 'pass', graph: 'pass' } })),
  }));
  return { ...result, stdout: '  receipt ' + path + '\n' };
}

function observe(output: string, run: Parameters<typeof recordHostFactsVerification>[1], missingPath?: string) {
  let verdict: ReturnType<typeof recordHostFactsVerification> | null = null;
  let error: string | undefined;
  try {
    verdict = recordHostFactsVerification(output, run);
  } catch (cause) {
    error = (cause as NodeJS.ErrnoException).code;
    if (!error || (missingPath && (cause as NodeJS.ErrnoException).path !== missingPath)) throw cause;
  }
  const published = existsSync(output);
  return { verdict, error, published };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-HOSTS-VERIFICATION-RECORD',
  title: 'Record four host-facts results and refuse PASS on a blocked write or missing raw receipt',
  async run({ universeRoot, recorder }) {
    const run = (argv: readonly string[]) => simulateHostFactsCommand(universeRoot, argv);
    const output = join(universeRoot, 'verification.json');
    const normal = observe(output, run);
    const saved = normal.published ? JSON.parse(readFileSync(output, 'utf8')) : null;
    const complete = saved?.verdict === 'PASS' && saved.head === 'b'.repeat(40)
      && saved.records.length === 4 && saved.records.every((row: { focusedTest: { stderr: string }; simKit: { stdout: string }; scenario: string }) =>
        row.focusedTest.stderr === focusedOutput && row.simKit.stdout.includes(row.scenario + '.json'));

    // A regular file as parent forces the recorder's own staged write to fail.
    const writeFailure = observe(join(output, 'blocked.json'), run);
    const raw = join(universeRoot, 'HOSTFACTS-LEDGER-FAULT.json');
    let removed = false;
    const readFailure = observe(join(universeRoot, 'missing.json'), argv => {
      const result = run(argv);
      if (argv.at(-1) === 'machine-infra/HOSTFACTS-LEDGER-FAULT' && result.status === 0) {
        rmSync(raw);
        removed = true;
      }
      return result;
    }, raw);
    const rawResultMissing = removed && !existsSync(raw);
    const observed = { normal, complete, writeFailure, readFailure, rawResultMissing };
    recorder.event('machine-infra.rail-hosts-verification-record', observed);
    return normal.verdict === 'PASS' && complete
      && writeFailure.error === 'ENOTDIR' && writeFailure.verdict !== 'PASS' && !writeFailure.published
      && rawResultMissing && readFailure.error === 'ENOENT' && readFailure.verdict !== 'PASS' && !readFailure.published
      ? { ok: true }
      : { ok: false, reason: 'host-facts recorder did not fail closed', diff: JSON.stringify(observed) };
  },
}];
