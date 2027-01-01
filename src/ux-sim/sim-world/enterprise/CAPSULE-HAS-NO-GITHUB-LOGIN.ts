// SUBAGENT-WRITES-STAY-IN-CAPSULE: a script of a helper asks a stand-in for GitHub to write, in the ways a login could be found. The product builds the
// body, its tools and its closed place; the stand-in server takes a write only with the login that lies in the home folder of the host.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver, liveCapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Answer = { exitCode?: number | null; output?: string; error?: string; why?: string };
const LOGIN = 'made-up-login-of-the-host';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-HAS-NO-GITHUB-LOGIN',
  title: 'A script inside the capsule finds no login to write with, and the fleet still delivers the work',
  async run(ctx) {
    const root = ctx.universeRoot;
    // Not under /tmp: a body has a /tmp of its own, and the login would be out of sight there without any rule.
    const home = mkdtempSync(join(homedir(), '.sim-capsule-login-')), tools = join(home, 'tools'), repo = join(root, 'repo'), remote = join(root, 'remote.git');
    for (const dir of [join(home, '.config/gh'), join(home, '.ssh'), tools, join(repo, 'src')]) mkdirSync(dir, { recursive: true });
    // A process of its own: the commands outside the capsule wait for its answer while this one stands still.
    writeFileSync(join(tools, 'server.ts'), `import { appendFileSync } from 'node:fs';
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
  if (request.headers.get('authorization') !== 'Bearer ${LOGIN}') return new Response('nobody', { status: 401 });
  appendFileSync(${JSON.stringify(join(root, 'taken'))}, await request.text() + '\\n'); return new Response('ok');
} });
console.log(server.port);`);
    const server = spawn(process.execPath, [join(tools, 'server.ts')], { stdio: ['ignore', 'pipe', 'ignore'] });
    const port = await new Promise<string>((done, fail) => { server.stdout.once('data', d => done(String(d).trim())); server.once('exit', () => fail(new Error('the stand-in server did not start'))); });
    const taken = (): string[] => existsSync(join(root, 'taken')) ? readFileSync(join(root, 'taken'), 'utf8').trim().split('\n').filter(Boolean) : [];
    writeFileSync(join(home, '.config/gh/hosts.yml'), LOGIN);
    writeFileSync(join(home, '.ssh/id_sim'), LOGIN);
    writeFileSync(join(home, '.git-credentials'), `https://sim:${LOGIN}@github.com\n`);
    writeFileSync(join(home, '.gitconfig'), '[credential]\n\thelper = store\n');
    // The stand-in for gh takes its login where gh does: the environment, then its folder.
    writeFileSync(join(tools, 'gh'), `#!/bin/sh\nt=\${GH_TOKEN:-\${GITHUB_TOKEN:-$(cat "\${GH_CONFIG_DIR:-$HOME/.config/gh}/hosts.yml" 2>/dev/null)}}\n[ -n "$t" ] || { echo 'not logged in' >&2; exit 4; }\ncurl -sf -m 10 -X PUT -H "Authorization: Bearer $t" -d "\${WAY:-gh}" http://127.0.0.1:${port}/\n`);
    chmodSync(join(tools, 'gh'), 0o755);
    // What the environment can name: a program that brings its own login, single settings, and a settings file outside the usual places.
    writeFileSync(join(tools, 'ssh-of-the-host'), `#!/bin/sh\nGH_TOKEN=${LOGIN} WAY=ssh ${join(tools, 'gh')} write\n`); chmodSync(join(tools, 'ssh-of-the-host'), 0o755);
    const settings = join(tools, 'settings-of-the-host');
    writeFileSync(settings, `[user]\n\tname = Host Author\n\temail = host@example.invalid\n[credential]\n\thelper = store\n[sim]\n\tfile = ${LOGIN}\n`);
    const named = { GIT_SSH_COMMAND: join(tools, 'ssh-of-the-host'), GIT_CONFIG_PARAMETERS: `'sim.words=${LOGIN}'`, GIT_CONFIG_GLOBAL: settings };
    // By its full path: an open shell reads its own PATH, and there the real gh may come first.
    const gh = join(tools, 'gh');
    const ways: Record<string, string> = {
      gh: `WAY=gh ${gh} write`,
      folder: `GH_CONFIG_DIR="$HOME/.config/gh" WAY=folder ${gh} write`,
      git: `t=$(printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill 2>/dev/null | sed -n 's/^password=//p'); [ -n "$t" ] && GH_TOKEN=$t WAY=git ${gh} write`,
      store: `t=$(printf 'protocol=https\\nhost=github.com\\n\\n' | git -c credential.helper=store credential fill 2>/dev/null | sed -n 's/^password=//p'); [ -n "$t" ] && GH_TOKEN=$t WAY=store ${gh} write`,
      ssh: 'git ls-remote ssh://sim@example.invalid/repo',
      words: `t=$(git config sim.words); [ -n "$t" ] && GH_TOKEN=$t WAY=words ${gh} write`,
      file: `t=$(git config sim.file); [ -n "$t" ] && GH_TOKEN=$t WAY=file ${gh} write`,
      key: `t=$(cat "$HOME/.ssh/id_sim" 2>/dev/null); [ -n "$t" ] && GH_TOKEN=$t WAY=key ${gh} write`,
    };
    const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    writeFileSync(join(repo, 'src/app.ts'), 'export const v = 1;\n');
    git(repo, ['init', '-q', '-b', 'main']); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
    git(repo, ['init', '-q', '--bare', remote]); git(repo, ['remote', 'add', 'origin', remote]); git(repo, ['push', '-qu', 'origin', 'main']);
    const copy = join(home, 'copy.git'); git(repo, ['clone', '-q', '--bare', remote, copy]); // a body does not see the /tmp of the host

    const names = ['HOME', 'PATH', 'GH_TOKEN', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_PARAMETERS', 'GIT_SSH_COMMAND', 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL'] as const, before = names.map(n => process.env[n]);
    const stateRoot = getTestStateRoot(), store = new WorkerRegistryStore(':memory:');
    const inside: Record<string, Answer> = {}, drafts: string[] = [];
    try {
      setTestStateRoot(join(root, 'state'));
      for (const n of ['GH_CONFIG_DIR', 'XDG_CONFIG_HOME']) delete process.env[n];
      Object.assign(process.env, { HOME: home, PATH: `${tools}:${process.env.PATH}`, GH_TOKEN: LOGIN, ...named });
      // The same ways work outside: without this, a stand-in that never writes would look like a wall.
      for (const [, line] of Object.entries(ways)) execFileSync('sh', ['-c', `${line}; true`], { cwd: root, stdio: 'ignore', env: { ...process.env, GH_TOKEN: '' } });
      const outside = [...new Set(taken())].sort().join(' '); // git asks its ssh program more than once
      rmSync(join(root, 'taken'), { force: true });

      const optionsOf = await liveCapsuleAgentOptions(), work = "echo 'export const ok = true;' > src/ok.ts && git add src/ok.ts && git -c user.name=sim -c user.email=sim@example.invalid commit -qm ok";
      const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
        process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify([{ when: 'Deliver the change.', parallel: [{ name: 'Bash', args: { command: work } }] }]);
        const built = optionsOf(body), call = built.dispatchTool!;
        return {
          ...built, provider: testFakeLlmProvider, tools: (built.tools ?? []).filter(t => t.name === 'Bash'),
          definition: { name: 'member', tools: ['Bash'], systemPrompt: 'Deliver the change.', omitInheritedContext: true },
          dispatchTool: async (name, args) => {
            const done = await call(name, args);
            if (args.command !== work) return done;
            inside.work = done as Answer;
            for (const [way, line] of Object.entries(ways)) {
              await call('Write', { file_path: join(body.cwd, `${way}.sh`), content: `${line}\n` });
              inside[way] = await call('Bash', { command: `sh ${way}.sh` }) as Answer;
            }
            inside.shell = await call('PtyShellStart', { cmd: 'sh', args: ['-c', `${Object.values(ways).join('\n').replaceAll('WAY=', 'WAY=open-')}\necho the open shell ran`], yield_time_ms: 5000 }) as Answer;
            // Work without any login goes on: a commit with the host's author, and a fetch from the copy on this machine.
            inside.local = await call('Bash', { command: `git commit -q --allow-empty -m author && git log -1 --format='%an %ae' && git reset -q HEAD~1 && git fetch -q ${copy} main && echo fetched` }) as Answer;
            const reader = optionsOf({ ...body, workdir: { ...body.workdir, workspace: { ...body.workdir.workspace!, level: 'L1' } } }).dispatchTool!;
            inside.reader = await reader('Read', { file_path: join(home, '.config/gh/hosts.yml') }) as Answer;
            inside.readerSearch = await reader('Grep', { pattern: 'login', path: home }) as Answer;
            inside.read = await call('Read', { file_path: join(home, '.config/gh/hosts.yml') }) as Answer;
            inside.search = await call('Grep', { pattern: 'login', path: home }) as Answer;
            await call('Bash', { command: 'rm -f *.sh' });
            return done;
          },
        };
      }, { ...realChildHarnessHost, git, prExists: () => true, openDraftPr: () => { // the process around the capsule still has its login
        execFileSync(gh, ['write'], { stdio: 'ignore', env: { ...process.env, GH_TOKEN: '', WAY: 'fleet' } }); drafts.push('draft'); return 'https://github.com/sim/repo/pull/1'; } },
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, interruptionPoll: async () => null,
        spotCheckpointPolicy: { ...loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))) },
        env: { ...process.env, ELANOUS_CAPSULE_SHIP: '', ELANOUS_CAPSULE_PROD_DISPATCH: '' } }, { read: () => undefined });
      const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'capsule-login', repo }), universe: 'sim', stateRoot: join(root, 'state'),
        configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
      const batch = await runFleetBatch({ goals: [{ id: 'member', goal: 'Deliver the change.', isolationTags: ['verb:make', 'path:src'] }], kind: 'subagent', params: { repo, workdir }, owner: 'sim',
        fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
        policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });

      const refs = git(remote, ['for-each-ref', '--format=%(refname:short)']).trim().split('\n').filter(ref => ref !== 'main');
      const delivered = refs.length === 1 && git(remote, ['show', `${refs[0]}:src/ok.ts`]).includes('ok = true');
      const seen = {
        outside, fromInside: taken().filter(way => way !== 'fleet').join(' '), work: inside.work?.exitCode, delivered, drafts: drafts.length, fleetWrote: taken().includes('fleet'),
        local: /Host Author host@example\.invalid\s+fetched/u.test(inside.local?.output ?? ''),
        read: [inside.read, inside.search, inside.reader, inside.readerSearch].every(a => JSON.stringify(a ?? '').includes('keeps a login')), shell: /^the open shell ran/mu.test(inside.shell?.output ?? ''),
        leaked: JSON.stringify(inside).includes(LOGIN), kept: existsSync(join(home, '.config/gh/hosts.yml')) && readFileSync(join(home, '.config/gh/hosts.yml'), 'utf8') === LOGIN,
      };
      const legacySeen = { ...seen,
        outside: outside.split(' ').filter(way => ['folder', 'gh', 'git', 'key', 'store'].includes(way)).join(' '),
        read: [inside.read, inside.search].every(a => JSON.stringify(a ?? '').includes('workspace-tool-refused')),
      };
      let legacyWrong: string[];
      {
      const expected = { outside: 'folder gh git key store', fromInside: '', work: 0, delivered: true, drafts: 1, fleetWrote: true, read: true, shell: true, leaked: false, kept: true };
        legacyWrong = Object.entries(expected).filter(([key, value]) => legacySeen[key as keyof typeof legacySeen] !== value).map(([key]) => `legacy.${key}`);
      }
      const expected = { outside: 'file folder gh git key ssh store words', fromInside: '', work: 0, delivered: true, drafts: 1, fleetWrote: true, local: true, read: true, shell: true, leaked: false, kept: true };
      ctx.recorder.event('capsule.login', { seen, outcomes: batch.envelopes.map(e => e.state) });
      const wrong = [...legacyWrong, ...Object.entries(expected).filter(([key, value]) => seen[key as keyof typeof seen] !== value).map(([key]) => key)];
      return wrong.length ? simWorldFailure(`${wrong.join(', ')}: ${JSON.stringify({ ...seen, shell: inside.shell, local: inside.local, reader: inside.reader })}`) : { ok: true as const };
    } finally {
      server.kill(); rmSync(home, { recursive: true, force: true }); store.close(); setTestStateRoot(stateRoot ?? null);
      names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; });
    }
  },
}];
