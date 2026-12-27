import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-76A56810D4483EF52EC0-PROOF';
const testFile = 'test/rules-contract.test.ts';
const testName = '헬퍼를 안 거친 기동 지점이 스냅샷과 정확히 같다(래칫)';
// bun test -t compiles the filter as a regex, so the parentheses must be escaped or the name matches nothing.
const testFilter = '헬퍼를 안 거친 기동 지점이 스냅샷과 정확히 같다\\(래칫\\)';
const snapshotLine = "    'src/agent-mission/tool-install.ts': 1,";
const brokenLine = "    'src/agent-mission/tool-install.ts': 0,";
const root = resolve(import.meta.dir, '../../../..');

/** Run the named ratchet through bun. A timeout, a spawn error, or any non-zero exit is a failure. */
export function runNamedRatchet(cwd: string): { readonly status: number | null; readonly output: string; readonly error: string | null } {
  const run = spawnSync(process.execPath, ['test', testFile, '-t', testFilter], {
    cwd, encoding: 'utf8', timeout: 120_000,
  });
  return {
    status: run.status,
    output: `${run.stdout ?? ''}\n${run.stderr ?? ''}`,
    error: run.error?.message ?? null,
  };
}

export function namedRatchetPassed(status: number | null, output: string, error: string | null): boolean {
  return error === null && status === 0
    && /(?:^|\n)\s*1 pass\s*(?:\n|$)/.test(output)
    && /(?:^|\n)\s*0 fail\s*(?:\n|$)/.test(output)
    && output.includes(`(pass)`) && output.includes(testName);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The spawnElanous bypass ratchet matches its snapshot on this checkout',
  async run(ctx) {
    const file = resolve(root, testFile);
    const original = readFileSync(file, 'utf8');
    if (!original.includes(snapshotLine) || original.includes(brokenLine)) {
      return simWorldFailure(`snapshot line missing or already broken in ${testFile}`, `${id}: cannot measure the mutation`);
    }
    const green = runNamedRatchet(root);
    if (!namedRatchetPassed(green.status, green.output, green.error)) {
      return simWorldFailure(
        `exit=${green.status}; error=${green.error ?? 'none'}\n${green.output.slice(-4000)}`,
        `${id}: named ratchet is not green on this checkout`,
      );
    }
    writeFileSync(file, original.replace(snapshotLine, brokenLine));
    let red: ReturnType<typeof runNamedRatchet>;
    try {
      red = runNamedRatchet(root);
    } finally {
      writeFileSync(file, original);
    }
    if (red.error !== null || red.status === 0 || !/(?:^|\n)\s*1 fail\s*(?:\n|$)/.test(red.output) || !/(?:^|\n)\s*0 pass\s*(?:\n|$)/.test(red.output)) {
      return simWorldFailure(
        `exit=${red.status}; error=${red.error ?? 'none'}\n${red.output.slice(-4000)}`,
        `${id}: lowering the snapshot did not bring the named failure back`,
      );
    }
    const again = runNamedRatchet(root);
    if (!namedRatchetPassed(again.status, again.output, again.error)) {
      return simWorldFailure(
        `exit=${again.status}; error=${again.error ?? 'none'}\n${again.output.slice(-4000)}`,
        `${id}: restoring the snapshot did not make the named ratchet green again`,
      );
    }
    if (readFileSync(file, 'utf8') !== original) {
      return simWorldFailure('test file differs from the bytes read at the start', `${id}: mutation was not restored`);
    }
    ctx.recorder.event('recovery.named-test-green', {
      testFile, testName, pass: 1, fail: 0,
      mutation: 'snapshot count 1 → 0 brought the named ratchet back to 0 pass / 1 fail',
      restored: 'snapshot count 0 → 1 returned 1 pass / 0 fail',
    });
    return { ok: true };
  },
}];
