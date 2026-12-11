import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveHandWorkRoots } from '../../../instance/work-root.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { createRailInstallDevice, RAIL_EDGE_CHECKOUT } from '../../../kit/stage-ledger/rail-world-install.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { recordWorldPhaseFact } from '../../../world-phase/index.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-EDGE-DIRTY-GUARD',
  title: 'The rail saves a dirty checkout before installation and hands avoid it',
  async run(ctx) {
    writeFileSync(join(ctx.universeRoot, 'config.json'), '{}');
    const home = join(ctx.universeRoot, 'host');
    const checkout = join(home, RAIL_EDGE_CHECKOUT);
    mkdirSync(checkout, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'sim');
    git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(checkout, 'tracked'), 'before\n');
    git('add', 'tracked');
    git('commit', '-qm', 'initial');
    const previous = git('rev-parse', 'HEAD').trim();
    writeFileSync(join(checkout, 'tracked'), 'target\n');
    git('commit', '-qam', 'target');
    const sha = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '--detach', previous);
    writeFileSync(join(checkout, 'tracked'), 'changed\n');
    const host = 'sim-worker';
    const at = new Date('2026-12-07T00:00:00Z');
    const policyFile = join(ctx.universeRoot, 'resource-facts.json');
    const ledgerPath = join(ctx.universeRoot, 'world.jsonl');
    writeFileSync(policyFile, '{}');
    writeFileSync(ledgerPath, '');
    recordWorldEvents([{ event: 'world-actor', at: at.toISOString(), by: 'sim-guardian', actor: {
      id: `vm:${host}`, host, kind: 'vm', mode: 'owner', registered: true,
      meta: { roles: ['gate', 'test'], health: 'healthy', paid: true, paidApproved: true },
    } }], ledgerPath);
    const commands: string[] = [];
    const boundary = {
      origin: async () => checkout,
      async run(_host: string, argv: readonly [string, ...string[]]) {
        commands.push(argv[0]);
        if (argv[0] === 'bun' || argv[0] === 'env') return '';
        if (argv[0] === 'eln') return `version ${sha}`;
        return execFileSync(argv[0], argv.slice(1), { cwd: home, env: { ...process.env, HOME: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      },
    };
    const install = createRailInstallDevice('sim-controller', undefined, boundary);
    const output: string[] = [];
    const errors: string[] = [];
    const rc = await railLedgerRun([], {
      stateRoot: ctx.universeRoot, host: 'sim-controller', env: { ELANOUS_ACTOR: 'graph:rail' },
      out: line => output.push(line), err: line => errors.push(line), railAllowed: () => true,
      readWorldFacts: () => resourceFacts({ policyFile, ledgerPath, now: at }), installHost: install,
      spawn() { throw new Error('unexpected shell wrapper'); },
    }, { worldHosts: true, railDir: join(ctx.universeRoot, 'rail'), pin: sha });
    const patchLine = output.find(line => line.includes('patch='));
    const patchPath = patchLine?.split('patch=')[1];
    let refused = false;
    try { resolveHandWorkRoots({ seat: 'HAND-07', cwd: checkout, homeDir: home, hqRoot: home }); }
    catch (error) { refused = error instanceof Error && error.message.includes('hand cwd refused'); }
    const patch = patchPath ? readFileSync(patchPath, 'utf8') : '';
    const clean = git('status', '--porcelain', '--untracked-files=no') === '';
    const ledger = readFileSync(join(ctx.universeRoot, 'stage-ledger', 'rail.jsonl'), 'utf8');
    const rows = ledger.trim().split('\n').map(line => JSON.parse(line) as { meta?: { patchPaths?: { host: string; patchPath: string }[] } });
    const receipt = !!patchPath && rows.some(row => row.meta?.patchPaths?.some(item => item.host === host && item.patchPath === patchPath));
    const cleanResult = await install({ host, sha, env: {} });
    const cleanInstall = cleanResult.ok && cleanResult.installedSha === sha && !cleanResult.patchPath;
    writeFileSync(join(checkout, 'tracked'), 'do not lose\n');
    const afterFailure: string[] = [];
    const failedInstall = createRailInstallDevice('sim-controller', undefined, {
      ...boundary,
      async run(remoteHost, argv) {
        afterFailure.push(argv.join(' '));
        if (argv[0] === 'sh') throw new Error('patch storage failed');
        return boundary.run(remoteHost, argv);
      },
    });
    const failure = await failedInstall({ host, sha, env: {} });
    const safeFailure = !failure.ok && failure.detail === 'rail dirty checkout preservation failed; save its changes and retry'
      && !afterFailure.some(command => command.includes(' checkout ') || command.startsWith('bun ') || command.startsWith('env '))
      && readFileSync(join(checkout, 'tracked'), 'utf8') === 'do not lose\n';
    const outside = resolveHandWorkRoots({ seat: 'HAND-07', cwd: `${checkout}-other`, homeDir: home, hqRoot: home });
    const outsideAllowed = outside?.effectiveCwd === `${checkout}-other`;
    const cli = await simCli(['rail', 'ledger', '--json'], { mode: 'spawn', stateRoot: ctx.universeRoot,
      configRoot: ctx.universeRoot, allowPaths: [['rail', 'ledger']] });
    const cliReceipt = cli.exitCode === 0 && !cli.stderr.includes('[test-isolation]') && !!patchPath && cli.stdout.includes(patchPath);
    const cliRoot = join(ctx.universeRoot, 'cli-state');
    mkdirSync(cliRoot, { recursive: true });
    writeFileSync(join(cliRoot, 'config.json'), '{}');
    const bin = join(ctx.universeRoot, 'remote-bin');
    mkdirSync(bin, { recursive: true });
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nfor arg do last=$arg; done\nexport HOME=${quote(home)}\ncd "$HOME"\nexec /bin/sh -c "$last"\n`, { mode: 0o700 });
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    writeFileSync(join(bin, 'eln'), `#!/bin/sh\nif [ "$1" = --version ]; then printf 'version %s\\n' ${quote(sha)}; fi\nexit 0\n`, { mode: 0o700 });
    git('remote', 'add', 'origin', checkout);
    recordWorldPhaseFact({ root: cliRoot, phase: 'dev-normal', ts: at.toISOString() });
    const cliRun = await simCli(['rail', 'run', '--world-hosts', '--rail-dir', join(cliRoot, 'rail'), '--pin', sha, '--pin-repo', checkout], {
      mode: 'spawn', stateRoot: cliRoot, configRoot: cliRoot, allowPaths: [['rail', 'run']],
      env: { HOME: ctx.universeRoot, PATH: `${bin}:${process.env.PATH ?? ''}`, RESOURCE_FACTS_POLICY: policyFile,
        RESOURCE_FACTS_LEDGER: ledgerPath, ELANOUS_ACTOR: 'graph:rail' },
    });
    const cliPatch = cliRun.stdout.split('\n').find(line => line.includes('patch='))?.split('patch=')[1];
    const cliEvent = cliRun.exitCode === 0 && !cliRun.stderr.includes('[test-isolation]') && !!cliPatch && readFileSync(cliPatch, 'utf8').includes('+do not lose')
      && readFileSync(join(cliRoot, 'stage-ledger', 'rail.jsonl'), 'utf8').includes(cliPatch)
      && git('status', '--porcelain', '--untracked-files=no') === '';
    const ok = rc === 0 && patch.includes('+changed') && clean && refused && receipt && cliReceipt && cleanInstall && safeFailure && outsideAllowed && cliEvent && commands.includes('env');
    ctx.recorder.event('rail.dirty-checked', { rc, saved: !!patchPath, clean, refused, receipt, cliReceipt, cleanInstall, safeFailure, outsideAllowed, cliEvent });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ rc, output, errors, clean, refused, receipt, cliReceipt, cleanInstall, safeFailure, outsideAllowed, cliEvent, cliRun, cliError: cli.stderr, commands }) };
  },
}];
