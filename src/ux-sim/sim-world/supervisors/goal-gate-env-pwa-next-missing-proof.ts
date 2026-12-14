import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const pwa = join(repo, 'apps/pwa');
const realGraphImport = 'src/acp/provider-catalog-contract.ts';
const manifest = readFileSync(join(pwa, 'package.json'), 'utf8');
const pkg = JSON.parse(manifest) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
const dependencies = [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies).filter((dep) => dep.startsWith('@types/'))];
const gate = join(repo, 'scripts/ci-pwa-build-gate.ts');

function runSlot(universe: string, state: 'healthy' | 'stale' | 'missing' | 'unrepairable', appDir = 'apps/pwa', changed = 'src/imported.ts') {
  const slot = mkdtempSync(join(universe, `${state}-`));
  const app = join(slot, appDir);
  const next = join(app, 'node_modules/next');
  const shim = join(slot, 'bun');
  const attempts = join(slot, 'attempts');
  const put = (path: string, content: string, mode?: number) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { mode });
  };

  put(join(slot, 'graphs/policies/pwa-gate.yaml'), `
appDir: ${appDir}
nextBinSpecifier: next/dist/bin/next
commandTimeoutMs: 30000
installMaxBufferBytes: 1048576
buildMaxBufferBytes: 1048576
`);
  put(join(app, 'package.json'), manifest);
  mkdirSync(join(app, 'scripts'), { recursive: true });
  for (const file of ['static-generation.ts', 'publish-static-generation.ts']) {
    copyFileSync(join(pwa, 'scripts', file), join(app, 'scripts', file));
  }
  for (const dir of ['scripts', 'skills/omni-crawl']) {
    mkdirSync(dirname(join(slot, dir)), { recursive: true });
    symlinkSync(join(repo, dir), join(slot, dir), 'dir');
  }
  mkdirSync(join(slot, 'node_modules'));
  if (changed === realGraphImport) {
    copyFileSync(join(pwa, 'tsconfig.json'), join(app, 'tsconfig.json'));
    symlinkSync(join(pwa, 'src'), join(app, 'src'), 'dir');
    symlinkSync(join(repo, 'src'), join(slot, 'src'), 'dir');
  } else {
    put(join(slot, 'src/imported.ts'), 'export const value = true;');
    put(join(app, 'entry.ts'), 'import "../../src/imported";');
    put(join(app, 'tsconfig.json'), JSON.stringify({ files: ['entry.ts'], compilerOptions: { types: [] } }));
  }

  const nextBin = `
    const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');
    if (process.argv[2] !== 'build') process.exit(1);
    appendFileSync(${JSON.stringify(attempts)}, 'next\\n');
    mkdirSync('out/_next', { recursive: true });
    mkdirSync('out/term', { recursive: true });
    writeFileSync('out/index.html', '<html>fixture</html>');
    writeFileSync('out/term/index.html', '<html>terminal</html>');
    writeFileSync('out/_next/build.js', '');
  `;
  if (state !== 'missing') {
    for (const dep of dependencies) {
      put(join(app, 'node_modules', dep, 'package.json'), '{}');
      if (dep.startsWith('@types/')) put(join(app, 'node_modules', dep, 'index.d.ts'), '');
    }
    put(join(next, 'dist/bin/next'), nextBin);
    if (state !== 'healthy') put(join(next, 'package.json'), '{"exports":{".":"./index.js"}}');
  }
  put(shim, `#!${process.execPath}
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
if (process.argv[2] !== 'install') {
  if (process.argv[2] === 'run' && process.argv[3] === 'build') {
    appendFileSync(${JSON.stringify(attempts)}, 'build\\n');
  }
  const result = Bun.spawnSync([${JSON.stringify(process.execPath)}, ...process.argv.slice(2)], {
    stdin: 'inherit', stdout: 'inherit', stderr: 'inherit',
  });
  process.exit(result.exitCode);
}
appendFileSync(${JSON.stringify(attempts)}, 'install\\n');
if (!process.argv.includes('--frozen-lockfile') || !process.argv.includes('--force')) process.exit(1);
if (${state === 'unrepairable'}) {
  console.error('error: fetch failed: registry connection reset');
  console.error('error: install failed');
  process.exit(1);
}
for (const dep of ${JSON.stringify(dependencies)}) {
  const dir = ${JSON.stringify(app)} + '/node_modules/' + dep;
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + '/package.json', '{}');
  if (dep.startsWith('@types/')) writeFileSync(dir + '/index.d.ts', '');
}
mkdirSync(${JSON.stringify(join(next, 'dist/bin'))}, { recursive: true });
writeFileSync(${JSON.stringify(join(next, 'dist/bin/next'))}, ${JSON.stringify(nextBin)});
`, 0o755);
  // Call the same gate entry as gate-cli with the synthetic slot checkout as cwd.
  const child = spawnSync(process.execPath, ['-e', `
    import { runPwaBuildGate } from ${JSON.stringify(gate)};
    process.exit(runPwaBuildGate({ cwd: process.cwd(), args: ['--changed-files', ${JSON.stringify(changed)}] }));
  `], {
    cwd: slot, encoding: 'utf8',
    env: { ...process.env, PATH: [slot, process.env.PATH].join(delimiter), ELANOUS_LIBGHOSTTY_WASM_DIR: '', ELANOUS_REQUIRE_LIBGHOSTTY_WASM: '0' },
  });
  return {
    status: child.status,
    attempts: existsSync(attempts) ? readFileSync(attempts, 'utf8').trim().split('\n') : [],
    output: child.stdout + child.stderr,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GATE-ENV-PWA-NEXT-MISSING-PROOF',
  title: 'A PWA-imported change builds in a slot and reseeds broken Next dependencies once',
  async run(ctx) {
    const healthy = runSlot(ctx.universeRoot, 'healthy', 'apps/pwa', realGraphImport);
    const stale = runSlot(ctx.universeRoot, 'stale');
    const missing = runSlot(ctx.universeRoot, 'missing');
    const missingAgain = runSlot(ctx.universeRoot, 'missing');
    const relocated = runSlot(ctx.universeRoot, 'healthy', 'apps/web');
    const direct = runSlot(ctx.universeRoot, 'healthy', 'apps/web', 'apps/web/public/robots.txt');
    const failed = runSlot(ctx.universeRoot, 'unrepairable');
    const c1 = healthy.status === 0 && healthy.attempts.join() === 'build,next'
      && healthy.output.includes('PWA 가 닿는 파일 1개 (src/acp/provider-catalog-contract.ts)')
      && relocated.status === 0 && relocated.attempts.join() === 'build,next'
      && relocated.output.includes('PWA 가 닿는 파일 1개 (src/imported.ts)')
      && direct.status === 0 && direct.attempts.join() === 'build,next'
      && direct.output.includes('apps/web/public/robots.txt');
    const e1 = stale.status === 0 && stale.attempts.join() === 'build,install,build,next'
      && missing.status === 0 && missing.attempts.join() === 'install,build,next'
      && missingAgain.status === 0 && missingAgain.attempts.join() === 'install,build,next';
    const u1 = failed.status === 1 && failed.attempts.join() === 'build,install'
      && failed.output.includes('PWA dependency reseed failed')
      && failed.output.includes('error: fetch failed: registry connection reset')
      && failed.output.includes('error: install failed');
    const observed = { C1: c1, E1: e1, U1: u1, healthy, stale, missing, missingAgain, relocated, direct, failed };
    ctx.recorder.event('sup:pwa-gate-slot-next', observed);
    return c1 && e1 && u1 ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
