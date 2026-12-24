import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { hostMemory, slotMemory } from '../../../kit/tsc-radius/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

function measure(mode: 'affected' | 'promotion' | 'ordinary', state: string): { output: string; status: number | null } {
  const root = mkdtempSync(join(tmpdir(), 'corefix-50251-'));
  const tree = join(root, 'tree'), policyDir = join(root, 'policy'), slots = join(root, 'slots');
  for (const dir of [tree, policyDir, slots, join(tree, 'src'), join(tree, 'apps/pwa/node_modules'), join(tree, 'node_modules/bun-types'), join(tree, 'node_modules/typescript/bin'), join(tree, 'node_modules/@typescript/native-preview/bin')]) mkdirSync(dir, { recursive: true });
  const put = (path: string, text: string) => writeFileSync(join(tree, path), text);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: tree, stdio: 'pipe' });
  put('.gitignore', 'node_modules/\n');
  put('apps/pwa/package.json', '{}');
  put('tsconfig.gate.json', '{"include":["src/**/*.ts"]}');
  put('src/model.ts', 'export interface Model { a: string }\nexport const value = 1;\n');
  git('init'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'sim'); git('add', '.gitignore', 'apps/pwa/package.json', 'tsconfig.gate.json', 'src/model.ts'); git('commit', '-m', 'base');
  put('src/model.ts', mode === 'promotion' ? 'export interface Model { a: string; b: number }\nexport const value = 2;\n' : 'export interface Model { a: string }\nexport const value = 2;\n');
  const memory = slotMemory(hostMemory());
  const reserve = Math.min(0.01, memory.totalGb * 0.001), cap = memory.totalGb - reserve;
  const occupied = cap * 0.7;
  const policySource = join(repo, 'graphs/policies');
  const policy = parse(readFileSync(join(policySource, 'tsc-radius.yaml'), 'utf8'));
  const slotPolicy = parse(readFileSync(join(policySource, 'tsc-radius-slots.yaml'), 'utf8'));
  slotPolicy.dir = slots; slotPolicy.mem_reserve_gb = 0.01; slotPolicy.mem_reserve_frac = 0.001; slotPolicy.wait_sec = 1; slotPolicy.poll_sec = 0.1;
  for (const k of Object.keys(slotPolicy.gb)) { slotPolicy.gb[k] = 0.01; slotPolicy.gb_tsgo[k] = mode === 'ordinary' ? 0.01 : cap * 2; slotPolicy.gb_bun[k] = slotPolicy.gb_tsgo[k]; }
  policy.slots = slotPolicy;
  policy.compiler = parse(readFileSync(join(policySource, 'tsc-radius-compiler.yaml'), 'utf8'));
  policy.dts = parse(readFileSync(join(policySource, 'tsc-radius-dts.yaml'), 'utf8'));
  writeFileSync(join(policyDir, 'policy.yaml'), stringify(policy));
  writeFileSync(join(slots, 'ledger.json'), JSON.stringify([{ id: 'other', pid: process.pid, owner: 'fixture', kind: 'gate-full', gb: occupied, startedAt: Date.now() }]));
  put('node_modules/@typescript/native-preview/package.json', JSON.stringify({version: policy.compiler.tsgo_version}));
  put('node_modules/@typescript/native-preview/bin/tsgo', 'process.exit(0);\n');
  put('node_modules/typescript/bin/tsc', mode === 'ordinary' ? 'process.exit(0);\n' : `const fs = require('node:fs'); const path = require('node:path');\nfor (const kind of ['gate-full','pwa-env']) fs.writeFileSync(path.join(${JSON.stringify(slots)}, 'size-tsc-'+kind+'.json'), JSON.stringify([${cap * 0.6}]));\nconsole.log("src/model.ts(1,1): error TS2322: Type 'number' is not assignable to type 'string'."); process.exit(2);\n`);
  const env: NodeJS.ProcessEnv = { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_TSC_RADIUS_POLICY: join(policyDir, 'policy.yaml'), ELANOUS_TSC_SLOT_DIR: slots, TSC_BASELINE_CACHE: '0', TSC_BASE_REF: 'HEAD', TMPDIR: root, ELANOUS_TSC_SLOTS: '1', NODE_ENV: 'test' };
  delete env.ELANOUS_TSC_CACHE_DIR;
  const child = spawnSync(process.execPath, [join(repo, 'scripts/ci-typecheck-changed.ts'), '--local'], { cwd: tree, env, encoding: 'utf8', timeout: 30000 });
  return { output: `${child.stdout ?? ''}\n${child.stderr ?? ''}\n${child.error ?? ''}`, status: child.status };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50251', title: 'A refused tsgo slot does not queue the merge-base check again',
  async run(ctx) {
    const affected = measure('affected', ctx.universeRoot), promotion = measure('promotion', ctx.universeRoot), ordinary = measure('ordinary', ctx.universeRoot);
    const failures: string[] = [];
    for (const part of ['C1', 'E1', 'U1']) {
      for (const [name, result, plan] of [['affected', affected, 'affected'], ['promotion', promotion, 'full']] as const) {
        const base = result.output.split('\n').find(line => line.includes('TSC_SLOT refused') && line.includes('owner=pregate-base:'));
        const observed = base ? /waited=(\d+)s/.exec(base)?.[1] ?? base : 'no base refusal';
        if (!result.output.includes(`"mode":"${plan}"`) || !result.output.includes('tsgo slot 없음') || !base || observed !== '0') failures.push(`${part}: ${name} after tsgo refusal expected real ${plan} gate and base wait 0s, observed ${JSON.stringify(observed)}; ${JSON.stringify(base ?? result.output.slice(-700))}`);
      }
      if (ordinary.status !== 0 || !ordinary.output.includes('판정 = tsgo PASS')) failures.push(`${part}: ordinary CLI expected tsgo PASS and exit 0, observed exit ${ordinary.status}; ${JSON.stringify(ordinary.output.slice(-1500))}`);
    }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true as const };
  },
}];
