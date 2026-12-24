import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { createRailInstallDevice, RAIL_EDGE_CHECKOUT } from '../../../kit/stage-ledger/rail-world-install.js';
import type { SimWorldScenario } from '../types.js';

async function scene(parent: string, mode: 'host' | 'cli' | 'wrong' | 'exact') {
  const root = mkdtempSync(join(parent, 'corefix-48435-'));
  try {
    const work = join(root, 'work'), remote = join(root, 'remote.git'), pin = join(root, 'pin'), home = join(root, 'home');
    mkdirSync(work); mkdirSync(home);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid' } }).trim();
    git(work, 'init', '-q', '-b', 'main');
    git(work, 'commit', '--allow-empty', '-qm', 'old');
    const old = git(work, 'rev-parse', 'HEAD');
    git(work, 'commit', '--allow-empty', '-qm', 'expected');
    const expected = git(work, 'rev-parse', 'HEAD');
    git(root, 'clone', '-q', '--bare', work, remote);
    git(root, 'clone', '-q', remote, pin);
    git(home, 'clone', '-q', '--no-checkout', remote, RAIL_EDGE_CHECKOUT);
    let installed = mode === 'wrong' ? old : expected;
    const advance = () => {
      if (mode !== 'host' && mode !== 'cli') return;
      git(work, 'commit', '--allow-empty', '-qm', 'concurrent update');
      installed = git(work, 'rev-parse', 'HEAD');
      git(work, 'push', '-q', remote, 'main');
    };
    const device = createRailInstallDevice('hq', pin, { origin: async () => remote, async run(_host, argv) {
      const [bin, ...args] = argv;
      if (bin === 'env') { advance(); return ''; }
      if (bin === 'eln') return `elanous ${installed}`;
      if (bin !== 'git' && bin !== 'sh') return '';
      return execFileSync(bin, args, { cwd: home, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: home } });
    } }, { restMs: 1 });
    const out: string[] = [], err: string[] = [];
    const facts = resolveFacts({ policy: null, actors: [{ id: 'host:hq', kind: 'host', host: 'hq', declaredState: 'on', state: 'on', reason: null, meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } }] });
    let called = false, deviceOk: boolean | undefined;
    const rc = await railLedgerRun([], { stateRoot: root, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'corefix-48435' },
      out: line => out.push(line), err: line => err.push(line), railAllowed: () => true, readWorldFacts: () => facts,
      installHost: async call => { called = true; if (mode === 'cli') { advance(); return { ok: true, installedSha: installed }; } const result = await device(call); deviceOk = result.ok; return result; },
      spawn() { throw new Error('unexpected wrapper'); },
    }, { worldHosts: true, railDir: join(root, 'rail'), pin: expected, pinRepo: pin, expectedSha: expected });
    return { rc, called, deviceOk, out, err, expected, installed };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48435', title: 'Rail verifies a concurrent install from separate repositories',
  async run(ctx) {
    const host = await scene(ctx.universeRoot, 'host');
    const cli = await scene(ctx.universeRoot, 'cli');
    const wrong = await scene(ctx.universeRoot, 'wrong');
    const exact = await scene(ctx.universeRoot, 'exact');
    const failures: string[] = [];
    if (!host.called || !host.deviceOk || host.rc !== 0) failures.push(`C1: expected host descendant accepted and rail rc 0, observed device=${host.deviceOk} rc=${host.rc} called=${host.called}`);
    if (!wrong.called || wrong.deviceOk !== false || wrong.rc === 0 || !exact.called || exact.deviceOk !== true || exact.rc !== 0) failures.push(`E1: expected older rejected and exact accepted, observed older=${wrong.deviceOk}/${wrong.rc} exact=${exact.deviceOk}/${exact.rc}`);
    if (!cli.called || cli.rc !== 0 || !cli.out.some(line => line.startsWith('hq: installed='))) failures.push(`U1: expected rail entry point to accept descendant with rc 0, observed rc=${cli.rc} called=${cli.called} output=${JSON.stringify(cli.out)} errors=${JSON.stringify(cli.err)}`);
    ctx.recorder.event('rail.concurrent-install', { host, cli, wrong, exact });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
