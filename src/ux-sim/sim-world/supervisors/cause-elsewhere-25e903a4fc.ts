import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const scene = 'SIX-WAYS-ASKED-GRANDMOTHER-IS-SEVENTY';

function boot(root: string, args: string[]) {
  mkdirSync(root, { recursive: true });
  const result = spawnElanousSync(args, {
    stateDir: root, cwd: repo, encoding: 'utf8', timeout: 90_000,
    env: { HOME: root, PATH: process.env.PATH, NODE_ENV: 'test', TMPDIR: root,
      ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_LLM_MODEL: 'hq:agy',
      ELANOUS_BRAIN_RELAY_URL: 'http://relay.invalid:1' },
  });
  return { ...result, stdout: result.stdout?.toString() ?? '', stderr: result.stderr?.toString() ?? '' };
}

function proveScene(root: string): string | undefined {
  const r = boot(root, [`--test=${root}`, 'sim', 'world', 'run', 'fleet', '--seed', '1', '--only', scene]);
  let summary: any;
  try { summary = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? ''); } catch { /* include output below */ }
  if (r.status !== 0 || summary?.ok !== true || summary?.counts?.pass !== 1 || summary?.scenarios !== 1)
    return `birthday scene: status=${r.status} error=${r.error?.message} stdout=${r.stdout} stderr=${r.stderr}`;
}

function proveOthers(root: string): string | undefined {
  const variants = [
    [`--test=${root}`, 'sim', 'world', 'run', 'fleet', '--seed', '1', '--only', 'SUBAGENT-REAL-BRAIN'],
    [`--test=${root}`, 'dev', '--help'],
    [`--test=${root}`, 'sim', 'world', 'run', 'fleet', '--seed', '1', '--only', scene, '--only', 'SUBAGENT-REAL-BRAIN'],
    [`--test=${root}`, 'sim', 'world', 'run', 'fleet', '--seed', '1', '--', '--only', scene],
  ];
  for (const args of variants) {
    const r = boot(root, args);
    if (r.status === 0 || !r.stderr.includes('production capsule refused'))
      return `guard changed for ${JSON.stringify(args)}: status=${r.status} stdout=${r.stdout} stderr=${r.stderr}`;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-LAND-REPAIR-67244-PROOF', title: 'Isolated birthday scene and capsule guard', async run(ctx) {
    const error = proveScene(join(ctx.universeRoot, 'repair-birthday')) ?? proveOthers(join(ctx.universeRoot, 'repair-other'));
    return error ? simWorldFailure('CLI boot boundary failed', error) : { ok: true };
  } },
  { id: 'CAUSE-ELSEWHERE-25E903A4FC-C1', title: 'Birthday scene starts through the shipped CLI', async run(ctx) {
    const error = proveScene(join(ctx.universeRoot, 'birthday-c1'));
    return error ? simWorldFailure('birthday scene did not pass', error) : { ok: true };
  } },
  { id: 'CAUSE-ELSEWHERE-25E903A4FC-C2', title: 'Other capsule boots remain guarded', async run(ctx) {
    const error = proveOthers(join(ctx.universeRoot, 'other-c2'));
    return error ? simWorldFailure('other CLI behavior changed', error) : { ok: true };
  } },
  { id: 'CAUSE-ELSEWHERE-25E903A4FC', title: 'Birthday scene and other capsule boots', async run(ctx) {
    const error = proveScene(join(ctx.universeRoot, 'birthday')) ?? proveOthers(join(ctx.universeRoot, 'other'));
    return error ? simWorldFailure('CLI boot boundary failed', error) : { ok: true };
  } },
];
