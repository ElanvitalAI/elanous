import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { judge, listTestFiles, parseAllowlist, scanFiles } from '../../../../scripts/ratchets/test-interference-patterns.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-89ABB1747CFFA0B00C173A67-PROOF',
  title: 'Repository interference ratchet',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'ratchet');
    mkdirSync(join(root, 'nested'), { recursive: true });
    const source = "import { test } from 'bun:test';\ntest('x', () => { process.env.FOO = '1'; });\n";
    writeFileSync(join(root, 'nested', 'existing.test.ts'), source);
    writeFileSync(join(root, 'nested', 'unrelated.txt'), 'keep me');
    const allow = parseAllowlist('env-without-restore\tnested/existing.test.ts\t1\n');
    const check = () => judge(scanFiles(listTestFiles(root), root), allow).fresh.length;
    if (check() !== 0) return simWorldFailure('Allowed baseline did not pass', 'baseline');
    writeFileSync(join(root, 'nested', 'new.test.ts'), source);
    if (check() !== 1) return simWorldFailure('New violation was not detected', 'new-violation');
    if (readFileSync(join(root, 'nested', 'unrelated.txt'), 'utf8') !== 'keep me') return simWorldFailure('Unrelated file changed', 'unrelated');
    let failed = false;
    try { scanFiles(['missing.test.ts'], root); } catch { failed = true; }
    if (!failed) return simWorldFailure('Missing input was treated as clean', 'missing-input');
    const repo = join(import.meta.dir, '../../../..');
    const child = Bun.spawn([process.execPath, 'scripts/ratchets/test-interference-patterns.ts'], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0 || !/checked at \d{4}-\d\d-\d\dT\S+ · scanned \d+ test files · new violations 0/.test(stdout)) return simWorldFailure(`${stdout}\n${stderr}`, 'repository-check');
    ctx.recorder.event('ratchet.checked', { newViolations: 0 });
    return { ok: true };
  },
}];
