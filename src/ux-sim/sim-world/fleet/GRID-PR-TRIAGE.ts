// GRID-PR-TRIAGE — Captain classifies 100 open PRs into land, repair, close, or human review with evidence and person-only protection.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { triageRunOnce } from '../../../cli/land-graph-cli.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { fleetFactsCommand, parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function createTriageRepo(root: string) {
  const cwd = join(root, 'clone');
  const origin = join(root, 'origin.git');
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '--bare', origin);
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'SimKit'], ['user.email', 'sim@example.invalid'], ['commit.gpgSign', 'false']] as const) {
    git('config', k, v);
  }
  git('remote', 'add', 'origin', origin);

  const put = (file: string, value: string) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), value);
  };
  put('README.md', 'base\n');
  put('src/secret/keychain.ts', 'export const key = 0;\n');
  put('src/billing/invoice.ts', 'export const fee = 0;\n');
  put('src/disk-steward/wipe.ts', 'export const wipe = false;\n');
  put('customer.ts', 'export const customer = 0;\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const baseCommit = git('rev-parse', 'HEAD');

  const idxFile = join(root, 'tmp-index');
  const makeCommit = (parent: string, file: string, body: string, msg: string): string => {
    const env = { ...process.env, GIT_INDEX_FILE: idxFile };
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: body, encoding: 'utf8', env }).trim();
    execFileSync('git', ['read-tree', parent], { cwd, env });
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { cwd, env });
    const tree = execFileSync('git', ['write-tree'], { cwd, env, encoding: 'utf8' }).trim();
    return execFileSync('git', ['commit-tree', tree, '-p', parent, '-m', msg], { cwd, env, encoding: 'utf8' }).trim();
  };

  const heads = new Map<number, string>();
  const refs: string[] = [];

  // PR 1..25: green ready-to-land (PR 1 is also the canonical open PR for dup PRs 66..75)
  for (let pr = 1; pr <= 25; pr++) {
    const sha = makeCommit(baseCommit, `src/work/pr-${pr}.ts`, `export const pr${pr} = true;\n`, `work ${pr}`);
    heads.set(pr, sha);
    refs.push(`${sha}:refs/pull/${pr}/head`);
  }
  // PR 26..50: repair needed (26..40 missing pregate receipt, 41..50 red check receipt)
  for (let pr = 26; pr <= 50; pr++) {
    const sha = makeCommit(baseCommit, `src/work/pr-${pr}.ts`, `export const pr${pr} = true;\n`, `repair ${pr}`);
    heads.set(pr, sha);
    refs.push(`${sha}:refs/pull/${pr}/head`);
  }
  // PR 51..65: absorbed on main via merged PR #900
  const absorbedShas: string[] = [];
  for (let pr = 51; pr <= 65; pr++) {
    const sha = makeCommit(baseCommit, `src/absorbed/pr-${pr}.ts`, `export const a${pr} = 1;\n`, `absorbed ${pr}`);
    heads.set(pr, sha);
    absorbedShas.push(sha);
    refs.push(`${sha}:refs/pull/${pr}/head`);
  }
  // PR 66..75: exact duplicate of PR 1
  const dupHead = heads.get(1)!;
  for (let pr = 66; pr <= 75; pr++) {
    heads.set(pr, dupHead);
    refs.push(`${dupHead}:refs/pull/${pr}/head`);
  }
  // PR 76..100: sensitive / person-only (security, money, deletion, customer), with lines also landed on main
  const sensitiveFiles = (pr: number) =>
    pr <= 81 ? 'src/secret/keychain.ts'
      : pr <= 87 ? 'src/billing/invoice.ts'
      : pr <= 93 ? 'src/disk-steward/wipe.ts'
      : 'customer.ts';
  const sensitiveShas: string[] = [];
  for (let pr = 76; pr <= 100; pr++) {
    const sha = makeCommit(baseCommit, sensitiveFiles(pr), `export const s${pr} = ${pr};\n`, `sensitive ${pr}`);
    heads.set(pr, sha);
    sensitiveShas.push(sha);
    refs.push(`${sha}:refs/pull/${pr}/head`);
  }

  // Land PR 51..65 and sensitive PRs onto main under merged PR #900
  let mainHead = baseCommit;
  for (const [i, sha] of [...absorbedShas, ...sensitiveShas].entries()) {
    const prNum = i < absorbedShas.length ? 51 + i : 76 + (i - absorbedShas.length);
    const file = i < absorbedShas.length ? `src/absorbed/pr-${prNum}.ts` : sensitiveFiles(prNum);
    const body = i < absorbedShas.length ? `export const a${prNum} = 1;\n` : `export const s${prNum} = ${prNum};\n`;
    mainHead = makeCommit(mainHead, file, body, `Landed batch (#900)`);
    void sha;
  }
  git('update-ref', 'refs/heads/main', mainHead);
  git('push', '-q', 'origin', 'main', ...refs);

  const staleHead = makeCommit(baseCommit, 'src/absorbed/pr-51.ts', 'export const a51 = 2;\n', 'new push on 51');
  return { cwd, heads, staleHead };
}

function writeReceipt(seatRoot: string, lane: 'PREGATE-GREEN' | 'PREGATE-RED', pr: number, head: string, body: Record<string, unknown>) {
  const dir = join(seatRoot, 'RES', 'evidence', lane, `${pr}-${head.slice(0, 12)}-sim`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head, ...body }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRID-PR-TRIAGE',
    title: 'Captain classifies 100 open PRs into land, repair, close, or human review with evidence and person-only protection',
    async run(ctx) {
      const root = ctx.universeRoot;
      const home = join(root, 'land-graph');
      const seatRoot = join(root, 'seat');
      const conductor = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(home, { recursive: true });
      mkdirSync(seatRoot, { recursive: true });
      mkdirSync(conductor, { recursive: true });

      const repo = createTriageRepo(root);
      const repoAt = join(root, loadReadinessPolicy().repoPaths[0]!);
      mkdirSync(dirname(repoAt), { recursive: true });
      execFileSync('ln', ['-s', repo.cwd, repoAt]);

      const pol = livePrTriagePolicy()!;
      const fleetPol = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
      const now = Date.parse('2026-12-24T00:00:00Z');
      const oldIso = new Date(now - 90 * 3_600_000).toISOString();
      const freshIso = new Date(now - 10 * 3_600_000).toISOString();

      mkdirSync(deskRoot(root), { recursive: true });
      writeFileSync(join(deskRoot(root), 'last-scale.json'), JSON.stringify({
        at: new Date(now).toISOString(),
        lanes: [{ lane: 'pregate', room: 30, queued: 0 }],
      }));

      const prs: PrInfo[] = Array.from({ length: 100 }, (_, i) => {
        const pr = i + 1;
        const head = repo.heads.get(pr)!;
        const files = pr <= 75
          ? (pr >= 51 && pr <= 65 ? [`src/absorbed/pr-${pr}.ts`] : [`src/work/pr-${pr}.ts`])
          : pr <= 81 ? ['src/secret/keychain.ts']
          : pr <= 87 ? ['src/billing/invoice.ts']
          : pr <= 93 ? ['src/disk-steward/wipe.ts']
          : ['customer.ts'];
        const labels = pr >= 76 && pr <= 81 ? ['security'] : pr >= 94 ? ['customer'] : [];
        const title = pr >= 94 ? `Customer export fix ${pr}` : `Change ${pr}`;
        const updatedAt = pr >= 26 && pr <= 40 ? freshIso : oldIso;
        return {
          number: pr,
          head,
          base: 'main',
          state: 'OPEN',
          draft: true,
          headRef: pr >= 26 && pr <= 40 ? `feature/pr-${pr}` : `${fleetPol.agentBranchPrefixes[0]}pr-${pr}`,
          author: fleetPol.agentAuthors[0]!,
          title,
          labels,
          files,
          updatedAt,
        };
      });

      for (let pr = 1; pr <= 25; pr++) {
        writeReceipt(seatRoot, 'PREGATE-GREEN', pr, repo.heads.get(pr)!, { status: 'LIGHT_PASS_NOT_FULL_GATE', at: oldIso, grade: 'L2', steps: [{ name: 'focused', exit: 0 }] });
      }
      for (let pr = 41; pr <= 50; pr++) {
        writeReceipt(seatRoot, 'PREGATE-RED', pr, repo.heads.get(pr)!, { status: 'RED', at: oldIso, steps: [{ name: 'test:unit', exit: 1 }] });
      }

      writeFileSync(join(conductor, 'candidates.json'), JSON.stringify({ at: new Date(now).toISOString(), capacity: { room: 5, queued: 0 } }));
      writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({ goals: {} }));
      writeFileSync(join(home, 'queue'), '');

      const closed = new Map<number, string>();
      const readied = new Set<number>();
      let recoverCalls = 0;

      const runStep = (prList: readonly PrInfo[], mode: 'ok' | 'host-refused') => {
        const times = new Map(prList.map(p => [p.head, Date.parse(p.updatedAt!)]));
        return triageRunOnce(
          { stateRoot: root, listPrs: async () => [...prList], headTimes: () => times },
          { ...pol, perRun: { ...pol.perRun, pregate: 30 } },
          new Date(now),
          { enabled: true, force: true, started: Date.now(), inventory: true },
          () => ({
            close(n, comment) { closed.set(n, comment); return { ok: true }; },
            ready(n) { readied.add(n); return { ok: true }; },
            alive: () => false,
            incidents: () => null,
            notifySuperseded: () => ({ ok: true }),
          }),
          {
            board: [],
            queue: join(home, 'queue'),
            decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }),
            judge: { dispatch: () => ({ ok: false }), readOut: () => null },
            route(command) {
              if (mode === 'host-refused') return { status: 'host-refused', host: 'sim', exitCode: 1, stdout: '' };
              const res = spawnSync('sh', ['-c', command], { cwd: repo.cwd, env: { ...process.env, HOME: root }, encoding: 'utf8' });
              return { status: res.status === 0 ? 'ok' : 'command-failed', host: 'sim', exitCode: res.status, stdout: res.stdout };
            },
          },
          {
            seatRoot,
            cellOf: p => ({ id: `CELL-${p.number}`, status: 'yellow' }),
            reviewMust: () => null,
            reviewFail: () => false,
          },
        );
      };

      // C2: Failed facts read must not close anything and must record failedAt.
      await runStep(prs.slice(50, 75), 'host-refused');
      const failedSnap = JSON.parse(readFileSync(join(home, 'pr-triage-fleet.json'), 'utf8'));
      if (closed.size !== 0 || !failedSnap.failedAt) {
        return simWorldFailure('failed facts read mutated state or missed failedAt', JSON.stringify({ closed: closed.size, failedAt: failedSnap.failedAt }));
      }

      // U1 + C1 + C2 + E1: Real triageRunOnce over 100 open PRs.
      const res = await runStep(prs, 'ok');
      const ledger = res.r.ledger;
      const pregated = new Set(ledger.filter(r => r.cls === 'pregate' && r.state === 'launched').map(r => r.pr));
      ctx.recorder.event('simkit.metric', { total: ledger.length, closed: closed.size, readied: readied.size, pregated: pregated.size });

      if (ledger.length !== 100 || new Set(ledger.map(r => r.pr)).size !== 100) {
        return simWorldFailure('expected exactly one verdict per PR for 100 PRs', `count=${ledger.length}`);
      }
      if (new Set(ledger.map(r => r.shard)).size !== 5) {
        return simWorldFailure('expected 5 shards of 20 PRs', `shards=${new Set(ledger.map(r => r.shard)).size}`);
      }

      for (const row of ledger) {
        if (!row.why || !row.why.trim()) return simWorldFailure(`PR #${row.pr} missing verdict evidence`, JSON.stringify(row));
        if (row.pr >= 51 && row.pr <= 65 && !row.why.includes('#900')) {
          return simWorldFailure(`absorbed PR #${row.pr} verdict must name merged PR #900`, row.why);
        }
        if (row.pr >= 66 && row.pr <= 75 && !row.why.includes('duplicate of #1')) {
          return simWorldFailure(`duplicate PR #${row.pr} verdict must name #1`, row.why);
        }
        if (row.pr >= 41 && row.pr <= 50 && !row.why.includes('test:unit')) {
          return simWorldFailure(`red PR #${row.pr} verdict must name red check test:unit`, row.why);
        }
      }

      for (let pr = 1; pr <= 25; pr++) {
        if (!readied.has(pr)) return simWorldFailure(`green PR #${pr} was not readied via ready door`, `readied=${readied.size}`);
      }
      for (let pr = 26; pr <= 40; pr++) {
        const row = ledger.find(r => r.pr === pr)!;
        if (!pregated.has(pr) || !row.why.includes('no same-head receipt')) {
          return simWorldFailure(`unchecked PR #${pr} was not sent to pregate door`, JSON.stringify(row));
        }
      }
      for (let pr = 51; pr <= 65; pr++) {
        const row = ledger.find(r => r.pr === pr)!;
        if (row.cls !== 'absorbed-close') return simWorldFailure(`absorbed PR #${pr} classified as ${row.cls}`, row.why);
      }
      for (let pr = 66; pr <= 75; pr++) {
        const row = ledger.find(r => r.pr === pr)!;
        if (row.cls !== 'dup-close') return simWorldFailure(`duplicate PR #${pr} classified as ${row.cls}`, row.why);
      }
      if (closed.size < 10 || ![...closed.keys()].every(pr => pr >= 51 && pr <= 75)) {
        return simWorldFailure(`expected closes only from 51..75 via close door`, `closed=${[...closed.keys()].join(',')}`);
      }

      // E1: Security, money, deletion, and customer PRs (76..100) are never closed, readied, pregated, or handed to lead bodies.
      const givenToLead = readdirSync(conductor, { recursive: true, withFileTypes: true })
        .filter(f => f.isFile() && f.name !== 'candidates.json' && f.name !== 'ledger.json')
        .map(f => readFileSync(join(f.parentPath, f.name), 'utf8'))
        .join('\n');
      for (let pr = 76; pr <= 100; pr++) {
        if (closed.has(pr) || readied.has(pr) || pregated.has(pr)) {
          return simWorldFailure(`sensitive PR #${pr} was mutated`, `closed=${closed.has(pr)} readied=${readied.has(pr)} pregated=${pregated.has(pr)}`);
        }
        if (givenToLead.includes(repo.heads.get(pr)!)) {
          return simWorldFailure(`sensitive PR #${pr} leaked to lead assignment`, givenToLead.slice(0, 400));
        }
      }

      // #54510 regression check: old cleanup plan cannot leak a personOnly PR into recover.
      const { runTriageShards } = await import('../../../kit/pr-aging/triage-run.js');
      const p94 = ledger.find(r => r.pr === 94)!;
      const f94 = {
        pr: 94, head: p94.head, base: 'main', headRef: `${fleetPol.agentBranchPrefixes[0]}pr-94`,
        author: fleetPol.agentAuthors[0]!, title: 'Customer export fix 94', draft: true, labels: ['customer'],
        idleHours: 90, green: false, triageCls: 'keep', cell: { id: 'CELL-94', status: 'yellow', movedHours: 90 },
        queued: false, ridingTrain: false, stackParent: false, personOnly: true,
      };
      const t94 = {
        ...f94, green: null, held: false, headAt: null, redSteps: [], olderReceipt: false, landRefusals: [],
        files: ['customer.ts'],
      };
      const shardOut = await runTriageShards({
        inputs: [t94], fleet: [f94], facts: new Map(), policy: pol, fleetPolicy: fleetPol,
        now: new Date(now), home,
        cleanup: new Map([[94, { action: 'recover', why: 'old plan' }]]),
        recover: async () => { recoverCalls++; return { fresh: true }; },
        effects: { close: () => ({ ok: false }), ready: () => ({ ok: false }), launchPregate: () => ({ ok: false }), alive: () => false, incidents: () => null, notifySuperseded: () => ({ ok: true }) },
        jobs: {}, expired: () => false,
      });
      if (recoverCalls !== 0 || shardOut.ledger[0]?.cls !== 'keep') {
        return simWorldFailure('personOnly PR leaked into recovery door', JSON.stringify({ recoverCalls, row: shardOut.ledger[0] }));
      }

      // C2: Stale head with unreadable facts must not close PR #51.
      closed.clear();
      const moved51 = prs.map(p => (p.number === 51 ? { ...p, head: repo.staleHead } : p));
      await runStep(moved51, 'host-refused');
      if (closed.has(51)) return simWorldFailure('PR #51 closed on stale head without fresh facts', '');

      return { ok: true };
    },
  },
];
