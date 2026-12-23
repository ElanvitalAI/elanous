import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWaitLinesReasonGate } from '../../../../scripts/ratchets/wait-lines-reason.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAIT-LINES-NEED-REASON',
  title: 'Reject new or modified wait lines without a reason comment while preserving legacy wait lines',
  async run({ recorder }) {
    const dir = mkdtempSync(join(tmpdir(), 'wait-lines-scene-'));
    const git = (...a: string[]) =>
      execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const quiet = () => {};
    try {
      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 't@t');
      git('config', 'user.name', 't');
      git('config', 'commit.gpgsign', 'false');
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(join(dir, 'src', 'job.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  await sleep(10);\n  return 1;\n}\n');
      git('add', '-A');
      git('commit', '-qm', 'legacy wait');
      git('checkout', '-qb', 'pr');

      // Legacy wait line untouched, unrelated edit passes green.
      writeFileSync(join(dir, 'src', 'job.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  await sleep(10);\n  return 2;\n}\n');
      const legacyGreen = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: quiet });

      // New unreasoned wait line fails red.
      writeFileSync(join(dir, 'src', 'job.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  await sleep(10);\n  await Bun.sleep(50);\n  return 2;\n}\n');
      const unreasonedRed = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: quiet });

      // New wait line with a reason comment passes green.
      writeFileSync(join(dir, 'src', 'job.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  await sleep(10);\n  // Allow child stdout buffer to flush before closing.\n  await Bun.sleep(50);\n  return 2;\n}\n');
      const reasonedGreen = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: quiet });

      // Finding 1: multiline sleep( call where only the argument on the next line changes must fail red.
      git('checkout', '-q', 'main');
      writeFileSync(join(dir, 'src', 'multiline.ts'), 'export async function waitMulti(sleep: (ms: number) => Promise<void>) {\n  await sleep(\n    100,\n  );\n}\n');
      git('add', 'src/multiline.ts');
      git('commit', '-qm', 'legacy multiline wait');
      git('checkout', '-q', 'pr');
      git('merge', '-q', 'main');
      writeFileSync(join(dir, 'src', 'multiline.ts'), 'export async function waitMulti(sleep: (ms: number) => Promise<void>) {\n  await sleep(\n    250,\n  );\n}\n');
      const multilineRed = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: quiet });
      writeFileSync(join(dir, 'src', 'multiline.ts'), 'export async function waitMulti(sleep: (ms: number) => Promise<void>) {\n  // Wait for retry window before next poll.\n  await sleep(\n    250,\n  );\n}\n');
      const multilineReasonedGreen = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: quiet });

      // Finding 2: shell sleep "$duration" and sleep .5 fail without reason; "sleep 5" inside a string passes.
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      writeFileSync(join(dir, 'scripts', 'wait.sh'), '#!/usr/bin/env bash\nsleep "$duration"\n');
      git('add', 'scripts/wait.sh');
      const shellVarRed = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: quiet });
      writeFileSync(join(dir, 'scripts', 'wait.sh'), '#!/usr/bin/env bash\nsleep .5\n');
      const shellDecimalRed = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: quiet });
      writeFileSync(join(dir, 'scripts', 'wait.sh'), '#!/usr/bin/env bash\necho "sleep 5"\n');
      const shellStringGreen = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: quiet });
      writeFileSync(join(dir, 'scripts', 'wait.sh'), '#!/usr/bin/env bash\n# Wait for socket bind.\nsleep "$duration"\n# Short settle before retry.\nsleep .5\n');
      const shellReasonedGreen = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: quiet });
      git('reset', '-q', 'HEAD', '--', 'scripts/wait.sh');
      rmSync(join(dir, 'scripts', 'wait.sh'));

      // Finding 3: unrelated trailing comment on the preceding code line must not count as a reason.
      writeFileSync(join(dir, 'src', 'job.ts'), 'export async function run(sleep: (ms: number) => Promise<void>, doOther: () => void) {\n  await sleep(10);\n  doOther(); // unrelated\n  await sleep(1);\n  return 2;\n}\n');
      const unrelatedPrevCommentRed = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: quiet });
      writeFileSync(join(dir, 'src', 'job.ts'), 'export async function run(sleep: (ms: number) => Promise<void>) {\n  await sleep(10);\n  // Allow child stdout buffer to flush before closing.\n  await Bun.sleep(50);\n  return 2;\n}\n');

      // Finding 4: missing/invalid --base must fail (1) with a diagnostic instead of passing.
      const invalidBaseLogs: string[] = [];
      const invalidBaseRed = runWaitLinesReasonGate({ cwd: dir, base: 'nonexistent-base-ref', log: m => invalidBaseLogs.push(m) });
      const invalidBaseHasDiag = invalidBaseLogs.join('\n').includes('nonexistent-base-ref');

      const checks = {
        legacyGreen,
        unreasonedRed,
        reasonedGreen,
        multilineRed,
        multilineReasonedGreen,
        shellVarRed,
        shellDecimalRed,
        shellStringGreen,
        shellReasonedGreen,
        unrelatedPrevCommentRed,
        invalidBaseRed,
        invalidBaseHasDiag,
      };
      recorder.event('wait-lines-reason.checked', checks);
      const ok = legacyGreen === 0
        && unreasonedRed === 1
        && reasonedGreen === 0
        && multilineRed === 1
        && multilineReasonedGreen === 0
        && shellVarRed === 1
        && shellDecimalRed === 1
        && shellStringGreen === 0
        && shellReasonedGreen === 0
        && unrelatedPrevCommentRed === 1
        && invalidBaseRed === 1
        && invalidBaseHasDiag;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(checks) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
