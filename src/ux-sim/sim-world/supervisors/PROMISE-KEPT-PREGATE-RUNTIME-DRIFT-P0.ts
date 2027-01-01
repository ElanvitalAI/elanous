import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { RUNTIME_TOOLS_REPO_DIR } from '../../../kit/pregate-runtime/drift.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'pregate.py';

type RepoFixture = { repo: string; previous: string; target: string; previousSha: string; targetSha: string };

function makeRepo(root: string, seed: number): RepoFixture {
  const repo = join(root, 'repo');
  const tools = join(repo, RUNTIME_TOOLS_REPO_DIR);
  mkdirSync(tools, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const previous = `CORE_PROOF = 0\nSEED = ${seed}\n`;
  const target = `CORE_PROOF = 1\nSEED = ${seed}\n`;
  writeFileSync(join(tools, file), previous);
  git('add', '.');
  git('-c', 'user.name=SimKit', '-c', 'user.email=sim@example.org', 'commit', '-qm', 'previous');
  const previousSha = git('rev-parse', 'HEAD');
  writeFileSync(join(tools, file), target);
  git('add', '.');
  git('-c', 'user.name=SimKit', '-c', 'user.email=sim@example.org', 'commit', '-qm', 'target');
  const targetSha = git('rev-parse', 'HEAD');
  return { repo, previous, target, previousSha, targetSha };
}

async function railInstall(root: string, fixture: RepoFixture, runtimeContent: string, revision: string) {
  const runtimeDir = join(root, 'runtime');
  const stateRoot = join(root, 'state');
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(join(runtimeDir, file), runtimeContent);
  writeFileSync(join(runtimeDir, `${file}.revision`), `${revision}\n`);
  mkdirSync(join(stateRoot, 'land-rail'), { recursive: true });
  writeFileSync(join(stateRoot, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head: fixture.targetSha, checkedAt: new Date(0).toISOString() }));
  const messages: string[] = [], errors: string[] = [];
  let calls = 0;
  const rc = await railLedgerRun(['fixture'], {
    stateRoot,
    now: () => new Date(0),
    host: 'fixture',
    out: () => {},
    err: line => errors.push(line),
    env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'promise-proof' },
    spawn: () => { calls++; return 0; },
    pregate: { repo: fixture.repo, runtimeDir, notify: message => messages.push(message) },
  });
  return {
    rc,
    calls,
    errors,
    messages,
    runtime: readFileSync(join(runtimeDir, file), 'utf8'),
    revision: readFileSync(join(runtimeDir, `${file}.revision`), 'utf8').trim(),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-PREGATE-RUNTIME-DRIFT-P0',
  title: 'Rail installs repo pregate and keeps an HQ-only edit beside the copy it replaces',
  async run(ctx) {
    const fixture = makeRepo(join(ctx.universeRoot, `seed-${ctx.seed}`), ctx.seed);
    const clean = await railInstall(join(ctx.universeRoot, 'clean'), fixture, fixture.previous, fixture.previousSha);
    const hqOnly = `${fixture.previous}HQ_ONLY = 1\n`;
    const blocked = await railInstall(join(ctx.universeRoot, 'hq-only'), fixture, hqOnly, fixture.previousSha);
    const expected = {
      clean: { rc: 0, runtime: fixture.target, revision: fixture.targetSha },
      hqOnly: { rc: 0, runtime: fixture.target, revision: fixture.targetSha, calls: 1, reportsDrift: true, kept: [hqOnly] },
    };
    const runtimeDir = join(ctx.universeRoot, 'hq-only', 'runtime');
    const observed = {
      clean: { rc: clean.rc, runtime: clean.runtime, revision: clean.revision },
      hqOnly: {
        rc: blocked.rc,
        runtime: blocked.runtime,
        revision: blocked.revision,
        calls: blocked.calls,
        reportsDrift: [...blocked.errors, ...blocked.messages].some(line => line.includes('runtime ≠ main')),
        kept: readdirSync(runtimeDir).filter(name => name.includes('.edited.')).map(name => readFileSync(join(runtimeDir, name), 'utf8')),
      },
    };
    ctx.recorder.event('pregate-runtime-install', { seed: ctx.seed, expected, observed });
    if (JSON.stringify(observed) !== JSON.stringify(expected)) {
      return simWorldFailure(`expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`);
    }
    return { ok: true };
  },
}];
