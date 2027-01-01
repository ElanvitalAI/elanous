// GOAL-FU-MAIN-525DBE02ADDFE87DD1F6-PROOF — prove #55203 at the real readiness sweep door.
// 칸: FU-MAIN-525DBE02ADDFE87DD1F6 · SCENE-AUTHOR-67F5745A37CB7EA3DB685FFE
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const targetName = 'WIN-READINESS-TAG-TRANSITION';
const repair = "p.required.has('node_modules') && p.native.includes('node-pty')";
const host: HostFact = {
  host: 'sim-posix-525', roles: ['review'], tags: ['os:linux'], paid: false, paidApproved: false, hq: false,
  health: 'healthy', state: 'active', priority: 1, ncpu: 4, note: null, source: 'ledger',
  registryHealth: 'ready', registryHealthRevision: 1,
};

function probe(policy: ReturnType<typeof loadReadinessPolicy>, includePty: boolean): string {
  const values: Record<string, string> = {
    epoch: '1', tailnet: 'ok', git: 'git version 2.49.0', node: `v${policy.nodeMinMajor}.0`, bun: '1.3.4', repo: process.cwd(),
    native: 'ok', disk_free_kb: '209715200', mem_total_kb: '67108864', root_free_kb: '209715200', data_disk: 'ok',
    tailnet_name: 'ok', gate_runtime: 'ok', gate_mirror: 'ok', remote_peer: 'ok', work_tree: 'true',
    origin_url: 'https://example.invalid/repo.git', git_name: 'sim', git_email: 'sim@example.invalid', gh: 'ok',
    codex: 'ok', brain_login: 'ok', gh_auth: 'ok', pod_host: 'ok', docker_bytes: '10737418240', brain_auth: 'ok',
    desktop: 'ok', eln_version: '1.0.0',
  };
  if (includePty) values.pty_spawn = 'ok';
  return Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n');
}

async function measure(policy: ReturnType<typeof loadReadinessPolicy>, includePty: boolean) {
  let written: any;
  const report = await sweepReadiness({
    policy, hosts: [host], done: null, now: () => new Date(1000),
    ssh: async () => ({ status: 0, stdout: probe(policy, includePty), stderr: '', startMs: 1000, endMs: 1000 }),
    writeRows: rows => { written = rows[0]?.row; return rows.length; },
  });
  return { result: report.results[0], written };
}

function runMutation(cwd: string, file: string) {
  const run = spawnSync(process.execPath, [file], { cwd, encoding: 'utf8', timeout: 30_000 });
  return { status: run.status, error: run.error, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}` };
}

function isolatedSource(ctx: SimWorldScenarioContext): string {
  const scratch = join(ctx.universeRoot, 'fu525-repair-mutation');
  mkdirSync(join(scratch, 'src/kit'), { recursive: true });
  cpSync(join(root, 'src/kit/host-readiness'), join(scratch, 'src/kit/host-readiness'), { recursive: true });
  for (const item of readdirSync(join(root, 'src'))) if (item !== 'kit') symlinkSync(join(root, 'src', item), join(scratch, 'src', item));
  for (const item of readdirSync(join(root, 'src/kit'))) if (item !== 'host-readiness') symlinkSync(join(root, 'src/kit', item), join(scratch, 'src/kit', item));
  for (const dir of ['node_modules', 'graphs', 'catalog', 'policies', 'docs', 'scripts', 'apps', 'plugins'])
    symlinkSync(join(root, dir), join(scratch, dir));
  const indexPath = join(scratch, 'src/kit/host-readiness/index.ts');
  const source = readFileSync(indexPath, 'utf8');
  if (source.split(repair).length !== 2) throw new Error('the #55203 repair is missing or ambiguous');
  writeFileSync(indexPath, source.replace(repair, "p.native.includes('node-pty')"));
  const mutation = join(scratch, 'fu525-repair-mutation.ts');
  writeFileSync(mutation, `import { loadReadinessPolicy, judgeReadiness } from './src/kit/host-readiness/index.js';
const policy = loadReadinessPolicy();
const required = new Set(policy.required); required.delete('node_modules');
const probe = { epoch:'1', tailnet:'ok', git:'git', node:'v25.0', bun:'1.3.4', repo:process.cwd(), native:'ok', disk_free_kb:'209715200', mem_total_kb:'67108864', root_free_kb:'209715200' };
const result = judgeReadiness(probe, { ...policy, windows: undefined, required }, 0);
console.log(JSON.stringify({ test: '${targetName}', verdict: result.verdict, failed: result.failed, pty: result.checks.find(c => c.id === 'pty_spawn') }));
if (result.verdict === 'ready') process.exit(0);
console.error('(fail) ${targetName} (pinned)'); process.exit(1);\n`);
  return mutation;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-525DBE02ADDFE87DD1F6-PROOF',
  title: 'Host readiness requires pty_spawn only when node_modules is required',
  async run(ctx) {
    const policy = loadReadinessPolicy();
    const relaxed = { ...policy, windows: undefined, required: new Set([...policy.required].filter(id => id !== 'node_modules')) };
    const repaired = await measure(relaxed, false);
    const explicitPty = await measure(relaxed, true);
    const mutationFile = isolatedSource(ctx);
    const mutant = runMutation(join(ctx.universeRoot, 'fu525-repair-mutation'), mutationFile);
    const observed = {
      repaired: { outcome: repaired.result?.outcome, failed: repaired.result?.failed, ptyRequired: repaired.result?.checks.find(c => c.id === 'pty_spawn')?.required, ptyOk: repaired.result?.checks.find(c => c.id === 'pty_spawn')?.ok },
      explicitPty: { outcome: explicitPty.result?.outcome, failed: explicitPty.result?.failed },
      mutation: { status: mutant.status, namedFailure: mutant.output.includes(`(fail) ${targetName}`), notReady: mutant.output.includes('"verdict":"not-ready"') },
    };
    ctx.recorder.event('fu-main-525-repair-proof', observed);
    const ok = repaired.result?.outcome === 'ready'
      && repaired.result.checks.find(c => c.id === 'pty_spawn')?.required === false
      && repaired.result.checks.find(c => c.id === 'pty_spawn')?.ok === false
      && explicitPty.result?.outcome === 'ready'
      && mutant.status === 1 && observed.mutation.namedFailure && observed.mutation.notReady;
    return ok ? { ok: true } : simWorldFailure(JSON.stringify(observed), 'pty_spawn policy repair or its disabling mutation did not produce the literal result');
  },
}];
