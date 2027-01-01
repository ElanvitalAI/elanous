// A real capsule hook examines a synthetic repair whose assertion was weakened.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-50760A7A-12949-1-REST-C1',
  title: 'Lost test refusal names the assertion on its heading',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), hook = join(ctx.universeRoot, 'hook');
    mkdirSync(repo, { recursive: true }); mkdirSync(hook, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'Sim');
    writeFileSync(join(repo, 'example.test.ts'), 'test("case", () => {});\n');
    git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'example.test.ts'), 'test("case", () => {});\nexpect(value).toBe(42);\n');
    git('add', '.'); git('commit', '-qm', 'target');
    const target = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'example.test.ts'), 'test("case", () => {});\nexpect(value).toBe(0);\n');
    git('add', '.'); git('commit', '-qm', 'repair');
    const head = git('rev-parse', 'HEAD');
    copyFileSync(resolve(import.meta.dir, '../../../worker/pre-push-hook.ts'), join(hook, 'hook.ts'));
    writeFileSync(join(hook, 'settings.json'), JSON.stringify({ fileCap: 20, extraFiles: 0, errors: 10, repairs: 2, ratchetGuides: {}, repairRemote: 'origin', repoUrl: '', gitLocationEnvKeys: [] }));
    writeFileSync(join(hook, 'repair-head'), target); writeFileSync(join(hook, 'repair-base'), base);
    writeFileSync(join(hook, 'pr-tests'), resolve(import.meta.dir, '../../../kit/fleet-conductor/lost-test.ts'));
    const run = spawnSync('bun', [join(hook, 'hook.ts')], { cwd: repo, input: `refs/heads/repair ${head} refs/heads/repair ${target}\n`, encoding: 'utf8' });
    const heading = run.stderr.split('\n').find(line => line.startsWith('repair-test-lost — push refused.')) ?? '';
    const feedback = JSON.parse(readFileSync(join(hook, 'feedback'), 'utf8')) as { message: string; retry: boolean };
    const failures = [
      ...(run.status === 1 ? [] : [`push status was ${run.status}`]),
      ...(heading === 'repair-test-lost — push refused. The repair took what a test asks: example.test.ts: expect(value).toBe(42);' ? [] : [`heading lacks lost test: ${heading}`]),
      ...(feedback.message.startsWith('repair-test-lost — push refused. The repair took what a test asks: example.test.ts: expect(value).toBe(42);\n') ? [] : ['feedback lost the identifying heading']),
      ...(feedback.message.includes('Put back what the test asked, word for word') && feedback.retry ? [] : ['refusal guidance or retry lost']),
    ];
    ctx.recorder.event('lost-test-refusal', { status: run.status, heading, failures });
    return failures.length ? simWorldFailure(failures.join(' · ')) : { ok: true };
  },
}];
