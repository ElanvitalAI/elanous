import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inspectScript, regressions, inScope } from './support/graph-script-logic-ratchet';

test('detects direct LLM CLI execution and multi-step orchestration', () => {
  expect(inspectScript('scripts/demo/real1.sh', 'claude -p "hello"\n')).toEqual(['direct LLM CLI invocation']);
  expect(inspectScript('packs/example/run.sh', 'codex exec "hello"\n')).toEqual(['direct LLM CLI invocation']);
  expect(inspectScript('scripts/ops/run.ts', "await execFile('fetch', []);\nawait execFile('publish', []);\n")).toEqual(['multiple process steps']);
  expect(inspectScript('scripts/ops/run.sh', 'fetch_data\npublish_data\n')).toEqual(['multiple shell steps']);
  expect(inspectScript('scripts/demo/real1.ts', 'async function run() { const a = await research(); const b = await judge(a); await publish(b); }')).toEqual(['multiple async steps', 'multiple async steps']);
  expect(inspectScript('packs/example/run.py', 'subprocess.run(["claude", "-p", prompt])\n')).toEqual(['direct LLM CLI invocation']);
  expect(inspectScript('scripts/demo/run.sh', 'elanous graph run demo.yaml\n')).toEqual([]);
  expect(inspectScript('scripts/demo/run.ts', "// claude -p is prohibited\nconst message = 'codex exec';\n")).toEqual([]);
});

test('changed scripts and packs do not add orchestration debt', () => {
  const root = resolve(import.meta.dir, '..');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const base = git('merge-base', 'HEAD', 'origin/main').trim();
  const changed = new Set([...git('diff', '--name-only', '-z', '--no-renames', base).split('\0'),
    ...git('ls-files', '--others', '--exclude-standard', '-z').split('\0')].filter(inScope));
  const violations: string[] = [];
  for (const path of changed) {
    if (!existsSync(resolve(root, path))) continue;
    const trackedAtBase = git('ls-tree', '--name-only', '-z', base, '--', path).split('\0').includes(path);
    const before = trackedAtBase ? git('show', `${base}:${path}`) : '';
    const added = regressions(inspectScript(path, before), inspectScript(path, readFileSync(resolve(root, path), 'utf8')));
    for (const finding of added) violations.push(`${path}: ${finding} — move logic into graph nodes or YAML policy`);
  }
  expect(violations).toEqual([]);
});

test('ratchets new violations without exempting a different existing violation', () => {
  expect(regressions(['direct LLM CLI invocation'], ['direct LLM CLI invocation', 'multiple process steps'])).toEqual(['multiple process steps']);
  expect(regressions(['direct LLM CLI invocation'], ['direct LLM CLI invocation'])).toEqual([]);
  expect(inScope('scripts/demo/run.sh')).toBe(true);
  expect(inScope('packs/example/run.ts')).toBe(true);
  expect(inScope('graphs/demo/run.yaml')).toBe(false);
  expect(inScope('scripts/example.test.ts')).toBe(false);
});
