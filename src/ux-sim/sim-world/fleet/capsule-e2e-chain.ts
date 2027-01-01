import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { git, rig } from './spot-edge-conductor.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { liveBatchRemote, type LiveBatchRemoteSeams } from '../../../worker/fleet-batch-remote.js';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import { classifyCapsuleStage, loadCapsuleStageCodes } from '../../../worker/capsule-stage.js';
import { nodeAutopsy, nodeCards, nodeHarvest, nodePlace, nodeRead, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { shellQuote } from '../../../kit/fleet-conductor/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { issueBrainReceipt, loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { liveBrainSupplyPort } from '../../../kit/brain-supply/live.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { liveRelayPolicy, HQ_RELAY_REF_PREFIX } from '../../../llm/brain-relay/policy.js';
import { TSC_HEAP_MB } from '../../../typecheck-ratchet.js';
import { acquireBaseFetchLock, syncBaseWithRemote } from '../../../git-fs/worktree.js';

const cases = {
  implement: ['S10','ok','LAVCSP'], repair: ['S10','ok','LAVC'],
  mismatch: ['S2','host/workrepo-mismatch',''], symlink: ['S10','ok','LAVCSP'],
  shell: ['S2','host/shell-env-missing',''], repo: ['S2','host/workrepo-missing',''],
  entrance: ['S3','launch/entrance-missing','L'], relay: ['S4','brain/relay-unreachable',''],
  heap: ['S6','verify/tsc-crash','LAV'], unchanged: ['S5','implement/tool-budget-no-change','LAA'],
  killed: ['S10','harvest/connection-closed',''],
  unknown: ['S1','place/brain-unresolved',''], pty: ['S10','ok','LAVC'],
} as const;
export type SceneCase = keyof typeof cases;
const isRepair = (name: SceneCase) => ['repair','relay','pty'].includes(name);
export type CapsuleDevice = { host: string; hq: string; origin: string; seams: LiveBatchRemoteSeams };
export async function capsule(root: string, name: SceneCase, shell = 'bash', mutation = '',
  device?: { spot?: boolean; origin?: string; hqSeenScene?: boolean; ready: (d: CapsuleDevice) => void }) {
  const home = mkdtempSync(join(realpathSync(root), 'capsule-'));
  const host = (device?.spot ? 'spot-' : '') + home.split('/').at(-1)!.toLowerCase();
  const repair = isRepair(name);
  const pr = 71, branch = 'sim/change', id = repair ? 'LAND-REPAIR-' + pr : 'CHAIN-CELL';
  const path = (f: string) => join(home, f);
  const read = (f: string) => existsSync(path(f)) ? readFileSync(path(f), 'utf8').trim() : '';
  const origin = device?.origin ?? path('origin.git'), hq = path('hq'), repo = path(loadRemoteUniversePolicy().repoDir.replace(/^~\//, ''));
  const head = () => git(origin, ['rev-parse', branch]).trim();
  let batch = '';
  // The conductor launches on a PR-capable coordinator which leases the spot via liveBatchRemote.
  const r = rig(path('loop-agents/fleet-conductor'), id, () => false, {
    readBatch: () => batch, prView: () => ({ state: 'OPEN', branch, head: head(), isDraft: false, labels: ['delegates:fleet'], title: '[OP] repair' }),
  });
  r.hosts = [id.toLowerCase()];
  const d = r.d(new Date());
  const ledger = readLedger(d), goal = ledger.goals[id]!;
  goal.contract = simCellContract(id);
  goal.goal += '\n\n' + contractDocumentBlock(goal.contract);
  if (repair) goal.kind = 'land-repair';
  writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify(ledger));
  const check = (code: ReturnType<typeof classifyCapsuleStage>, summary: string) => {
    const expected = cases[name];
    assert.deepEqual([code.stage, code.reason, read('trace')], [...expected], name + ' observed ' + code.stage + ' ' + code.reason + ' trace=' + read('trace') + ' ' + summary + ' ' + read('gate.log').slice(-600));
    return code.reason;
  };
  // The real `fleet batch` entry as the conductor starts it: a goals file in FLEET_BATCH_WORK, the HQ state root, the envelopes on stdout.
  const viaBatch = (goalText: string, brainName?: string) => {
    const work = path('batch-work'); mkdirSync(work, { recursive: true });
    writeFileSync(join(work, 'goals.json'), JSON.stringify([{ id, goal: goalText, cell: id, ...(brainName ? { brain: brainName } : {}) }]));
    const out = spawnElanousSync(['--config-dir', home, 'fleet', 'batch',
      '--goals-file', join(work, 'goals.json'), '--json', '--kind', 'child-harness', '--repo', hq],
      { bin: join(import.meta.dir, '../../../../bin/elanous.mjs'), stateDir: home, encoding: 'utf8', timeout: 40000, env: { ...process.env, SIM_HOME: home, ELANOUS_STATE_DIR: home, FLEET_BATCH_WORK: work, ELANOUS_LLM_MODE: 'real' } });
    const stdout = out.stdout.toString();
    const line = stdout.trim().split('\n').filter(l => l.startsWith('{')).at(-1);
    assert(line, 'batch printed no envelopes: ' + stdout.slice(-300) + out.stderr.toString().slice(-300));
    return { text: line, envelope: JSON.parse(line).envelopes[0] as { state: string; stage?: string; reason?: string; owner?: string; summary: string } };
  };
  // The refusal reaches the conductor's harvest through the batch answer; the ledger row is what autopsy and cards read.
  const refusedAtBatch = (bd: typeof d, text: string, envelope: { state: string; stage?: string; reason?: string; summary: string }) => {
    assert.equal(envelope.state, 'refused', envelope.summary);
    batch = text;
    nodeHarvest(bd);
    const row = readLedger(bd).goals[id]!;
    assert.deepEqual([envelope.stage, envelope.reason], [row.stage, row.reason], envelope.summary);
    return check({ stage: row.stage!, reason: row.reason!, owner: row.owner! }, envelope.summary);
  };
  if (name === 'unknown' && mutation !== 'C') {
    nodePlace(d);
    assert.equal(r.launches.length, 1, readLedger(d).goals[id]?.why);
    const { text, envelope } = viaBatch(r.launches[0]!.goals[0]!.goal, id);
    return refusedAtBatch(d, text, envelope);
  }
  const backend = Object.values(ACP_LLM_BACKENDS)[0]!;
  const brain = name === 'unknown' && mutation !== 'C' ? id : backend.id + ':' + loadSupplyContract().shapes.code!.ladder[0];
  const supply = await issueBrainReceipt({ who: host, what: id, shape: 'code', how_many: 1, brain }, loadSupplyContract(),
    { ...liveBrainSupplyPort(), ping: async () => ({ ok: true, toolCalls: 1 }) });
  if (!supply.ok) return check(classifyCapsuleStage(supply.refused), supply.refused);
  if (device?.origin) git(home,['clone',origin,hq]);
  else {
  git(home, ['init','-q','--bare','-b','main',origin]);
  git(home, ['init','-q','-b','main',hq]);
  // Match the checkout so worker debug logs alone cannot trigger a recovery commit.
  writeFileSync(path('hq/.gitignore'), '/log/\n');
  writeFileSync(path('hq/README.md'), 'base\n');
  // The external fixture's manifest is discovered by the production gate. Only tsc is synthetic.
  writeFileSync(path('hq/tsconfig.json'), '{}');
  writeFileSync(path('hq/tsconfig.gate.json'), '{}');
  mkdirSync(path('hq/scripts'), { recursive: true });
  writeFileSync(path('hq/scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
  writeFileSync(path('hq/Makefile'), 'test:\n\tbun check.ts\n');
  writeFileSync(path('hq/check.ts'), `
    import { runChildTypecheck } from '${join(import.meta.dir, '../../../self-implement/seams.ts')}';
    const r = runChildTypecheck(process.cwd(), 'tsc', ['--noEmit']);
    if (r.status !== 0) throw Error(r.signal || r.error?.message || r.out);`);
  git(hq, ['add','.']); git(hq, ['commit','-qm','base']); git(hq, ['remote','add','origin',origin]); git(hq, ['push','origin','main']);
  }
  if (repair) {
    // A repair PR carries its own changed test (JS: no TypeScript diff for the pre-push typecheck · the repair gate runs the PR's focused tests from its merge base).
    git(hq, ['checkout','-qb',branch]); writeFileSync(path('hq/open.test.js'), "import { test } from 'bun:test';\nimport { appendFileSync } from 'node:fs';\n" +
      "test('open', () => { appendFileSync(process.env.HOME + '/trace', 'V'); });\n"); // V = the repair gate ran the PR's focused test
    git(hq, ['add','open.test.js']); git(hq, ['commit','-qm','open']); git(hq, ['push','origin',branch]);
  }
  const before = git(hq, ['rev-parse','HEAD']).trim();
  const fault = device?.hqSeenScene ? 'hq-seen' : device && name !== 'repo' ? 'canary' : ['A','F','H','C','E'].includes(mutation) ? name : mutation || name;
  if (fault !== 'repo') {
    git(home, ['clone','--depth=1','file://' + origin,repo]); git(repo, ['remote','set-url','origin',origin]);
    git(repo, ['config','user.name','SimKit']); git(repo, ['config','user.email','sim@example.invalid']);
    if (name === 'mismatch') git(repo, ['remote','set-url','origin',hq]);
    if (name === 'symlink') symlinkSync(repo, path('alias'));
    // The hooks name the scene's own folder. They wrote to "$HOME", and HQ's own push of a repair head (fleet-conductor graph-nodes: git -c
    // core.hooksPath=… push) runs in the process of whoever runs the scene: its S went into that person's real home (~/trace, ~/commit on
    // four machines, 2027-01-01). What the made-up host does is told from what HQ does by the HOME it runs with, and both stay in here.
    const here = shellQuote(home), mine = '[ "$HOME" = ' + here + ' ]';
    writeFileSync(join(repo,'.git/hooks/post-commit'), '#!/bin/sh\n' + mine + ' || { printf C >> ' + shellQuote(path('hq-trace')) + '; exit 0; }\n' +
      'test -f ' + shellQuote(path('commit')) + ' && exit 0; printf C >> ' + shellQuote(path('trace')) + '\ngit rev-parse HEAD > ' + shellQuote(path('commit')), { mode: 0o755 });
    if (!device) writeFileSync(join(origin,'hooks/pre-receive'), '#!/bin/sh\nif ' + mine + '; then printf S >> ' + shellQuote(path('trace')) + '; else printf S >> ' + shellQuote(path('hq-trace')) + '; fi\n' +
      (mutation === 'J' ? 'echo "push refused" >&2; exit 1' : 'exit 0'), { mode: 0o755 });
    if (name === 'implement' && !device) {
      const lock = join(repo,'.git/elanous-fetch-coalesce/repository-fetch.lock');
      mkdirSync(lock, { recursive: true });
      const holder = spawn('sh', ['-c','sleep .25; rm "$1/owner.json"; rmdir "$1"', 'lock', lock]);
      writeFileSync(join(lock,'owner.json'), JSON.stringify({ pid: holder.pid, token: host }));
      if (mutation === 'E' && !acquireBaseFetchLock(lock, 0)) return check(classifyCapsuleStage('repository fetch lock held'), 'fetch lock');
      syncBaseWithRemote(repo,'origin/main',false);
      assert(!existsSync(lock), 'fetch bypassed lock');
    }
  }
  if (!device) nodePlace(d);
  if (!device) assert.equal(r.launches.length, 1, readLedger(d).goals[id]?.why);
  const dir = path('bin'); mkdirSync(dir);
  const bin = (file: string, body: string) => writeFileSync(join(dir,file), '#!/bin/sh\n' + body, { mode: 0o755 });
  const worker = join(import.meta.dir, 'capsule-e2e-worker.ts');
  bin('eln', fault === 'hq-seen'
    ? `SIM_HOME=${shellQuote(home)} exec ${shellQuote(process.execPath)} --preload ${shellQuote(join(import.meta.dir, 'hq-seen-batch-preload.ts'))} ${shellQuote(join(import.meta.dir, '../../../../bin/elanous.mjs'))} --test --config-dir ${shellQuote(home)} "$@"`
    : 'if [ "$1" = "--version" ]; then echo "0.4.28-sim"; exit 0; fi\nexec bun -e ' + shellQuote(`import {worker} from ${JSON.stringify(worker)}; await worker((await Bun.stdin.json())[0])`));
  bin('gh', `case "$1 $2" in
    "pr create") git ls-remote origin refs/heads/$BRANCH | grep -q "^$(git rev-parse HEAD)" || exit 1
      printf P >> "$HOME/trace"; echo "https://github.com/sim/repo/pull/$PR";;
    "pr view") printf '{"headRefName":"%s","createdAt":"%s","state":"OPEN","isDraft":true}' "$BRANCH" "$(date -u +%FT%TZ)";;
    "api --paginate") echo '[]';;
    "pr list") if [ "$3" != "--head" ]; then echo '[]'; fi;;
    "repo view") echo '{"defaultBranchRef":{"name":"main"},"nameWithOwner":"sim/repo"}';;
    *) exit 1;;
  esac`);
  bin(backend.bin.command, 'exit 0');
  const profile = shell === 'bash' ? '.bash_profile' : '.zprofile';
  writeFileSync(path(profile), 'export PATH=/usr/bin:/bin\n' + (fault === 'shell' ? '' : 'export PATH="$HOME/bin:' + dirname(process.execPath) + ':$PATH"\n'));
  const facts = resourceFacts({ ledgerPath: path('ledger'), policyFile: path('facts') });
  const ssh = path('ssh');
  writeFileSync(ssh, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o755 });
  const policy = { ...d.policy, placement: { ...d.policy.placement, remoteRepo: repo }, ship: { ...d.policy.ship, gitSsh: ssh } };
  git(hq, ['config', 'url.' + repo + '.insteadOf', host + ':' + repo]);
  const seams: LiveBatchRemoteSeams = { policy, artifactRoot: path('spill'),
    readPr: () => ({ state: 'OPEN', branch, head: head(), base: git(hq, ['rev-parse','main']).trim(), crossRepository: false }),
    pin: () => ({ account: null, why: 'spot', env: { ELANOUS_LLM_MODEL: HQ_RELAY_REF_PREFIX + liveRelayPolicy().policy.order[0],
      ...(fault === 'relay' ? {} : { ELANOUS_BRAIN_RELAY_URL: 'http://relay.invalid' }) } }),
    exec(argv) {
      const cmd = argv.at(-1)!;
      const script = cmd.slice('bash -lc '.length);
      const child = spawn(shell, ['-lc', `export HOME="$SIM_HOME"; . "$HOME/${profile}"; exec bash -c ${script}`], {
        stdio: ['pipe','pipe','pipe'], cwd: home, env: { NODE_ENV: 'test', HOME: home, SIM_HOME: home, ZDOTDIR: home, PATH: '/usr/bin:/bin', BRANCH: branch, PR: String(pr),
          FAULT: fault, ELANOUS_TSC_SLOT_DIR: path('slots'), ELANOUS_STATE_DIR: join(repo,'.elanous-test'), ELANOUS_LLM_MODE: 'real' } });

      if (cmd.includes('fleet batch')) {
        const beat = () => { if (child.stdin.writable) { child.stdin.write('\n'); setTimeout(beat, 100).unref(); } };
        setTimeout(beat, 100).unref();
      }
      return child;
    },
  };
  if (device) { device.ready({ host, hq, origin, seams }); return 'prepared'; }
  const remote = liveBatchRemote(origin, 30000, seams, { repo: hq, facts: { ...facts, hosts: [{ host, preemptible: repair, source: 'ledger', roles: ['hand'], paid: false,
    paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null }] } });
  let claims = 0;
  const unexpected = async (): Promise<never> => { throw Error('local spawn'); };
  const result = await runFleetBatch({ goals: [{ id, cellId: id, goal: r.launches[0]!.goals[0]!.goal,
    brainEnv: supply.receipt.env, ...(repair ? { pr } : {}) }], policy: loadFleetBatchPolicy(), kind: 'child-harness',
    host: { hostname: r.launches[0]!.host, cpus: 8, load1: 8, totalRamMb: 32768, freeRamMb: 32768 }, remoteRoom: { slots: { [host]: 1 }, skipped: [] },
    remote: { ...remote, ...(['A','F'].includes(mutation) ? { notReadyReason: undefined } : {}),
      // F also drops the checkout diagnostic a worker that tried to prepare the missing checkout raises (#48326).
      ...(mutation === 'F' ? { ready: (h: string, sig?: AbortSignal) => remote.ready(h, sig).catch(() => false) } : {}),
      ...(mutation === 'H' ? { run: async (...args: Parameters<typeof remote.run>) => {
        const reply = await remote.run(...args);
        return reply.state === 'lost' ? { ...reply, detail: 'lost' } : reply;
      } } : {}) }, sleep: async () => {}, fleet: { spawn: unexpected, collect: unexpected, stop: unexpected },
    cellDoor: { claim() { claims++; return { ok: true }; }, release() { claims--; }, bind() {} } });
  assert.equal(claims, 0);
  batch = JSON.stringify(result);
  const e = result.envelopes[0]!;
  // Exhaust retries on this tick so the actual failure reaches the human card port.
  const checkCard = name === 'shell' || name === 'heap';
  const tick = checkCard ? { ...d, policy: { ...d.policy,
    infraFailure: { ...d.policy.infraFailure, requeueMax: 0 },
    placement: { ...d.policy.placement, retryMax: 0 },
  } } : d;
  nodeHarvest(tick);
  const rows = Object.values(readLedger(d).goals);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.stage, rows[0]!.reason], [e.stage,e.reason], e.summary);
  if (name === 'killed') {
    assert.equal(read('killed'), 'SIGKILL');
    assert.equal(git(repo,['worktree','list']).trim().split('\n').length, 1);
  }
  if (name === 'mismatch') assert.deepEqual([e.owner, rows[0]!.owner], ['GUARDIAN','GUARDIAN']);
  if (checkCard) {
    const recipients: string[] = [];
    d.ports.mail = (key, _from, to) => {
      if (key.startsWith('fleet-card:' + id + ':')) recipients.push(to);
      return true;
    };
    nodeAutopsy(tick);
    nodeCards(tick);
    assert.deepEqual(recipients, [loadCapsuleStageCodes().owner_by_stage[cases[name][0]]]);
  }
  if (name === 'symlink') {
    const { env, argv, mode } = JSON.parse(read('receipt'));
    const flag = argv[argv.indexOf('--config-dir') + 1];
    assert.notEqual(env.ELANOUS_STATE_DIR, flag);
    assert.equal(realpathSync(env.ELANOUS_STATE_DIR), realpathSync(flag));
    // CAPSULE-LIVE-REALPATH (#48455): a stamp and a config dir that differ only by a symlink are the same live capsule.
    assert.deepEqual([env.ELANOUS_STATE_DIR_SOURCE, mode], ['derived', 'real']);
  }
  if (mutation === 'J') {
    assert.equal(read('trace'), 'LAVCS');
    assert.match(e.summary, /failed node open-pr .*self-implement PR push/);
    assert.equal(git(origin, ['branch','--list',branch]).trim(), '');
  }
  const code = check({ stage: e.stage!, reason: e.reason!, owner: e.owner! }, e.summary);
  if (code !== 'ok') assert.notEqual(e.state, 'done');
  if (code === 'ok') {
    const walk = JSON.parse(read('walk'));
    assert.equal(walk.graphId, 'si-pipeline');
    assert(walk.path.includes('gate'));
    assert.equal(walk.path.at(-1), repair ? 'worktree-completed' : 'pr-opened');
    assert.equal(e.state,'done'); assert.equal(rows[0]!.pr,pr, e.summary);
    assert.notEqual(head(),before); assert.equal(git(origin,['rev-parse', repair ? branch + '^' : branch]).trim(), read('commit'));
    if (repair) {
      // HQ itself published the repair head: its push is recorded in the scene's folder, not in anybody's home.
      assert.equal(read('hq-trace'), 'S');
      assert(git(origin,['log','-1','--format=%B',branch]).includes('Repair-Of: ' + before));
      assert(e.summary.includes(head().slice(0,12)), e.summary);
    }
    const receipt = JSON.parse(read('receipt'));
    assert.equal(receipt.mode, 'real');
    assert.equal(receipt.env.ELANOUS_STATE_DIR_SOURCE, 'derived');
    assert.equal(receipt.env.ELANOUS_HARNESS_ENTRANCE, 'fleet-child-harness');
    assert(receipt.argv.includes('--config-dir'));
    // An implement runs the project gate (child typecheck heap). A repair runs only its PR's focused tests (#48333 repair gate).
    if (!repair) assert(read('heap').includes(String(TSC_HEAP_MB)));
  }
  return code;
}

export const sceneCases = (repair?: boolean) =>
  (Object.keys(cases) as SceneCase[]).filter(name => repair === undefined || repair === isRepair(name));

export async function runChain(root: string, record: (name: string, reason: string) => void, only?: SceneCase) {
  for (const shell of ['bash', 'zsh']) assert(Bun.which(shell), 'Fleet capsule scene requires a ' + shell + ' login shell');
  const queue = (only ? [only] : sceneCases()).flatMap(name =>
    (name === 'implement' || name === 'repair' ? ['bash', 'zsh'] : ['bash']).map(shell => ({ name, shell })));
  const drain = async () => {
    for (let next; (next = queue.shift());) {
      const { name, shell } = next;
      record(shell + '-' + name, await capsule(root, name, shell));
    }
  };
  const runs = await Promise.allSettled([drain(), drain()]);
  for (const run of runs) if (run.status === 'rejected') throw run.reason;
}
