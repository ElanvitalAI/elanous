// Actual capsule cleanup retains a server-only commit at a fake HQ, and protects changed or live folders.
// One resident macrophage spawn writes one disk row and closes its spawn line after one pass.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge, sweepHandDisk } from '../../../kit/reap/hand-wt-age.js';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { saveFleetHeadAtHq } from '../../../kit/reap/fleet-hq-save.js';
import { readRemovedFoldersLedger, removedFoldersLedgerPath } from '../../../kit/reap/removed-commit-ledger.js';
import type { SimWorldScenario } from '../types.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { memorySpawnLedger, runSubAgents, SUB_AGENTS } from '../../../guardian-agent/subagents.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { fileMemory } from '../../../judge-butler/memory.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENDED-FOLDERS-GO-WHEN-HQ-HOLDS-THE-COMMIT',
  title: 'Ended folders leave after headquarters retains their commits',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home'), repo = join(home, 'repo'), root = join(home, 'hands'), state = join(home, 'state');
    mkdirSync(repo, { recursive: true }); mkdirSync(root, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.name', 'Sim'); git(repo, 'config', 'user.email', 'sim@example.test');
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n'); writeFileSync(join(repo, 'tracked'), 'base\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
    const sha = git(repo, 'rev-parse', 'HEAD');
    const make = (name: string, pid: number) => {
      const batch = join(home, 'fleet-work', `fc-${name}`), tree = join(batch, 'tree');
      mkdirSync(batch, { recursive: true }); git(repo, 'worktree', 'add', '-qb', name, tree);
      writeFileSync(join(batch, 'launch.pid'), `${pid}\n`); return tree;
    };
    const key = make('key', 999999999), dirty = make('dirty', 999999999), live = make('live', process.pid), clean = make('clean', 999999999), moved = make('moved', 999999999);
    const only = make('only', 999999999), failed = make('failed', 999999999), hqMoved = make('hq-moved', 999999999);
    writeFileSync(join(only, 'tracked'), 'server-only\n'); git(only, 'commit', '-qam', 'server-only');
    const onlyHead = git(only, 'rev-parse', 'HEAD');
    writeFileSync(join(failed, 'tracked'), 'failed-transfer\n'); git(failed, 'commit', '-qam', 'failed-transfer');
    const failedHead = git(failed, 'rev-parse', 'HEAD');
    writeFileSync(join(hqMoved, 'tracked'), 'before-answer\n'); git(hqMoved, 'commit', '-qam', 'before-answer');
    const hqMovedHead = git(hqMoved, 'rev-parse', 'HEAD');
    const hqHome = join(home, 'hq-home'), hqRepo = join(hqHome, 'elanous-hq', 'repo.git');
    mkdirSync(join(hqHome, 'elanous-hq'), { recursive: true });
    git(home, 'init', '-q', '--bare', hqRepo);
    let movedAfterConfirmation = false;
    mkdirSync(join(key, 'node_modules', '.cache', 'tool'), { recursive: true });
    writeFileSync(join(key, 'node_modules', '.cache', 'tool', 'server.pem'), 'synthetic-key');
    writeFileSync(join(dirty, 'tracked'), 'changed\n');
    const policy = loadHandWtAgePolicy(), listFile = join(state, 'list.json');
    const pass = (now: Date) => {
      const list = openDeletionList(listFile, now, policy.listedForMin);
      const deps = { ...liveHandWtAgeDeps, now: () => now, freeMb: () => 111, busyPaths: () => [],
        hqHost: () => 'synthetic-hq',
        hqBundleTransport: (_host: string, script: string, bundle: string) => {
          const bundleHead = git(home, 'bundle', 'list-heads', bundle, 'HEAD');
          if (bundleHead === `${failedHead} HEAD`) return { status: 1, stdout: '' };
          const fd = openSync(bundle, 'r');
          try {
            const result = spawnSync('sh', ['-c', script], { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8', env: { ...process.env, HOME: hqHome } });
            if (result.status === 0 && bundleHead === `${hqMovedHead} HEAD`) git(hqMoved, 'commit', '--allow-empty', '-qm', 'after-hq-answer');
            return { status: result.status, stdout: result.stdout ?? '' };
          } finally { closeSync(fd); }
        },
        git: (args: readonly string[], cwd: string, timeout?: number, env?: Readonly<Record<string, string>>) => {
          if (cwd === moved && args.join(' ') === 'rev-parse --verify HEAD' && !movedAfterConfirmation &&
              readRemovedFoldersLedger(removedFoldersLedgerPath(state)).some(row => row.folder === moved && row.status === 'pending')) {
            git(moved, 'commit', '--allow-empty', '-qm', 'concurrent work');
            movedAfterConfirmation = true;
          }
          return args[0] === 'remote' && args[1] === 'get-url' ? { status: 0, stdout: 'https://github.com/sim/repo.git' }
            : args[0] === 'ls-remote' ? { status: 0, stdout: `${sha}\trefs/heads/main\n` }
            : liveHandWtAgeDeps.git(args, cwd, timeout, env);
        } };
      const receipt = runHandWtAge({ root, homeDir: home, stateRoot: state, apply: true, policy, list }, deps); list.save(); return receipt;
    };
    const first = pass(new Date('2030-01-01T00:00:00Z'));
    const second = pass(new Date('2030-01-02T00:00:00Z'));
    assert.equal(first.kept['login or key file'], 1);
    assert.equal(second.kept['login or key file'], 1);
    assert.equal(second.kept['fleet-checkout-dirty'], 1);
    assert.equal(second.kept['fleet-pid-in-use'], 1);
    assert.equal(existsSync(join(key, 'node_modules', '.cache', 'tool', 'server.pem')), true);
    assert.equal(existsSync(dirty), true); assert.equal(existsSync(live), true);
    assert.equal(movedAfterConfirmation, true);
    assert.equal(second.kept['head-changed'], 1);
    assert.equal(existsSync(moved), true);
    assert.notEqual(git(moved, 'rev-parse', 'HEAD'), sha);
    assert.equal(existsSync(clean), false);
    assert.equal(existsSync(only), false);
    assert.equal(git(home, `--git-dir=${hqRepo}`, 'show', `${onlyHead}:tracked`), 'server-only');
    assert.equal(git(home, `--git-dir=${hqRepo}`, 'rev-parse', `refs/elanous/reaped/${onlyHead}`), onlyHead);
    assert.equal(existsSync(failed), true);
    assert.equal(second.kept['hq-fetch-failed'], 1);
    assert.equal(existsSync(hqMoved), true);
    assert.equal(git(home, `--git-dir=${hqRepo}`, 'rev-parse', `refs/elanous/reaped/${hqMovedHead}`), hqMovedHead);
    assert.notEqual(git(hqMoved, 'rev-parse', 'HEAD'), hqMovedHead);
    assert.equal(second.kept['changed-during-salvage'], 1);
    const repeat = make('repeat', 999999999);
    git(repeat, 'commit', '--allow-empty', '-qm', 'repeated-hq-save');
    const repeatHead = git(repeat, 'rev-parse', 'HEAD');
    const transport = (_host: string, script: string, bundle: string) => {
      const fd = openSync(bundle, 'r');
      try { const r = spawnSync('sh', ['-c', script], { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8', env: { ...process.env, HOME: hqHome } }); return { status: r.status, stdout: r.stdout ?? '' }; }
      finally { closeSync(fd); }
    };
    const firstSave = saveFleetHeadAtHq(repeat, repeatHead, { host: 'synthetic-hq', transport });
    assert.deepEqual(firstSave, { ok: true, where: `hq:synthetic-hq:refs/elanous/reaped/${repeatHead}` });
    const refPath = join(hqRepo, 'refs', 'elanous', 'reaped', repeatHead), before = statSync(refPath);
    assert.deepEqual(saveFleetHeadAtHq(repeat, repeatHead, { host: 'synthetic-hq', transport }), firstSave);
    const after = statSync(refPath);
    assert.deepEqual([after.ino, after.mtimeMs], [before.ino, before.mtimeMs]);
    // One more than the configured limit proves both the cap and the next pass.
    const capHome = join(ctx.universeRoot, 'cap-home'), capState = join(capHome, 'state'), capRoot = join(capHome, 'hands');
    mkdirSync(capRoot, { recursive: true });
    const capTrees: string[] = [];
    for (let n = 0; n < 41; n++) {
      const batch = join(capHome, 'fleet-work', `fc-cap-${String(n).padStart(2, '0')}`), tree = join(batch, 'tree');
      mkdirSync(batch, { recursive: true }); git(repo, 'worktree', 'add', '-qb', `cap-${n}`, tree);
      writeFileSync(join(batch, 'launch.pid'), '999999999\n'); capTrees.push(tree);
    }
    const capPass = (now: Date) => {
      const list = openDeletionList(join(capState, 'list.json'), now, policy.listedForMin);
      const deps = { ...liveHandWtAgeDeps, now: () => now, freeMb: () => 111, busyPaths: () => [], heldAtHq: (_: string, id: string) => id === sha,
        git: (args: readonly string[], cwd: string, timeout?: number, env?: Readonly<Record<string, string>>) =>
          args[0] === 'remote' && args[1] === 'get-url' ? { status: 0, stdout: 'https://github.com/sim/repo.git' }
            : args[0] === 'ls-remote' ? { status: 0, stdout: `${sha}\trefs/heads/main\n` }
            : liveHandWtAgeDeps.git(args, cwd, timeout, env) };
      const receipt = runHandWtAge({ root: capRoot, homeDir: capHome, stateRoot: capState, apply: true, policy, list }, deps);
      list.save(); return receipt;
    };
    capPass(new Date('2030-01-01T22:00:00Z'));
    const capped = capPass(new Date('2030-01-02T00:00:00Z'));
    assert.equal(capped.removed.filter(path => capTrees.includes(path)).length, 40);
    assert.equal(capTrees.filter(existsSync).length, 1);
    const remainder = capPass(new Date('2030-01-02T02:00:00Z'));
    assert.equal(remainder.kept['not-listed-before'] ?? 0, 0);
    assert.equal(remainder.removed.filter(path => capTrees.includes(path)).length, 1);
    assert.equal(capTrees.filter(existsSync).length, 0);
    const ledger = join(home, 'disk-events.jsonl'); writeFileSync(ledger, '');
    const asked: string[] = [];
    const now = new Date('2030-01-02T00:00:00Z');
    const pulseRoot = join(home, 'pulse');
    const memory = fileMemory(pulseRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const post = () => null;
    const view: GuardianView = { now, probes: [], procs: new Map(), registry: new Map(), ready: null, hands: null };
    const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post, audit: () => {} };
    const diskReport: { rows: ReturnType<typeof sweepHandDisk> } = { rows: null };
    const spec = SUB_AGENTS.find(s => s.id === 'macrophage');
    assert.ok(spec, 'the actual macrophage is declared');
    const spawnLedger = memorySpawnLedger(memory);
    const result: { pulse?: ReturnType<typeof runResidentPulse> } = {};
    const spawned = runSubAgents({ due: [{ spec, why: 'event disk-pressure' }], ledger: spawnLedger, now, resource: () => 'hosts:server-a', runners: {
      macrophage: () => {
        result.pulse = runResidentPulse({ stateRoot: pulseRoot, now, memory, onlySub: 'macrophage', probes: () => [],
      fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], post,
      heavy: () => ({ view, ports, close: () => {} }), beat: () => {},
      handDisk: () => diskReport.rows = sweepHandDisk(['server-a', 'server-a'], {
        path: ledger, now, isLocal: () => false, actorOf: host => ({ id: `host:${host}`, kind: 'host' }),
        ask: host => { asked.push(host); return { schema: 'hand-wt-age-answer/1', root: '/synthetic', freeMbNow: 111, last: null, running: false, started: true }; },
      }),
        });
        assert.ok(result.pulse?.subResult);
        return result.pulse?.subResult;
      },
    } });
    assert.deepEqual(spawned.ran.map(r => r.agent), ['macrophage']);
    assert.deepEqual(spawnLedger.openLines(), []);
    const spawnCases = memory.cases(2000).filter(c => c.kind === 'spawn' && c.subject === 'macrophage-1');
    assert.equal(spawnCases.length, 2);
    assert.equal(spawnCases.filter(c => c.why.startsWith('open ·')).length, 1);
    assert.equal(spawnCases.filter(c => c.why.startsWith('close · KPI ok')).length, 1);
    const diskEvents = readResourceLedger(ledger).filter(e => e.event === 'world-actor' && e.actor.id === 'host:server-a');
    assert.equal(diskEvents.length, 1);
    assert.deepEqual(asked, ['server-a']);
    assert.deepEqual(diskReport.rows?.map(row => [row.host, row.status, row.facts.lastAt]), [['server-a', 'pressure', null]]);
    assert.ok(result.pulse?.subResult, 'the macrophage reporting pass returned');
    assert.ok(result.pulse?.subResult.kpi.value.includes('손 트리 지움 0'), JSON.stringify(result.pulse?.subResult));
    ctx.recorder.event('disk-reporting-pass', { report: result.pulse?.subResult });
    ctx.recorder.event('partial-capsule-safety', { first: first.kept, second: second.kept, cleanRemoved: !existsSync(clean), hqCommitReadable: git(home, `--git-dir=${hqRepo}`, 'show', `${onlyHead}:tracked`) === 'server-only', serverOnlyRemoved: !existsSync(only), failedTransferKept: existsSync(failed), movedAfterHqKept: existsSync(hqMoved), diskReports: diskReport.rows?.length });
    return { ok: true };
  },
}];
