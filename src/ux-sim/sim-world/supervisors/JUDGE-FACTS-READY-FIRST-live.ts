import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { butlerHome } from '../../../judge-butler/memory.js';

const READY_COUNT = 24;
const OTHER_COUNT = 336;

export async function runLiveEntry(stateDir: string, ready: readonly number[], other: readonly number[]): Promise<string | null> {
  const [{ liveContext }, { runTick }, { boardVersion }, { addItem, setItem }, { setBoard }, { writeSchedule }] = await Promise.all([
    import('../../../judge-butler/live.js'),
    import('../../../judge-butler/body.js'),
    import('../../../release-loop/board-version.js'),
    import('../../../release-loop/checklist.js'),
    import('../../../release-loop/current-board.js'),
    import('../../../release-loop/feature-store.js'),
  ]);
  const version = boardVersion();
  setBoard({ to: version, by: 'OP', cause: 'start', ledgerRoot: stateDir });
  writeSchedule(version, { cutAt: '2999-01-01T00:00:00.000Z' }, 'OP', stateDir);
  for (const pr of other) {
    const id = `OTHER-${pr}`;
    addItem(version, { id, title: id, owner: 'OP', priority: 'P2', body: id, doneCriterion: 'done', source: 'scene' } as never);
    setItem(version, id, { status: 'yellow', evidence: `#${pr} merged` }, 'OP');
  }
  for (const pr of ready) {
    const id = `READY-${pr}`;
    addItem(version, { id, title: id, owner: 'OP', priority: 'P2', body: id, doneCriterion: 'done', source: 'scene' } as never);
    setItem(version, id, { status: 'yellow', evidence: `#${pr} merged` }, 'OP');
  }
  addItem(version, { id: 'SHARED', title: 'SHARED', owner: 'OP', priority: 'P2', body: 'SHARED', doneCriterion: 'done', source: 'scene' } as never);
  setItem(version, 'SHARED', { status: 'yellow', evidence: `#${ready[0]} merged\n#${ready[1]} merged` }, 'OP');
  const live = await liveContext(new Date('2026-12-22T09:29:00.000Z'), {}, 1);
  try {
    const tick = await runTick(live.view, {
      ...live.ports,
      sign: () => { throw new Error('nothing can be signed without facts'); },
    });
    const wantedFile = join(butlerHome(stateDir), 'facts-reader', 'wanted.json');
    if (!existsSync(wantedFile)) {
      return `liveContext expected facts-reader/wanted.json after runTick (waiting ${tick.factsMissDeferred}), observed no wanted.json`;
    }
    const wanted = JSON.parse(readFileSync(wantedFile, 'utf8')) as { prs?: number[] };
    const asked = wanted.prs ?? [];
    const all = [...ready, ...other];
    const count = (pr: number) => asked.filter(n => n === pr).length;
    const badC1 = all.find(pr => count(pr) !== 1);
    if (badC1 !== undefined || asked.length !== all.length) {
      return `liveContext C1 expected each of ${all.length} PRs requested once, observed PR ${badC1 ?? 'none'} ${badC1 === undefined ? 'unknown' : count(badC1)} times and ${asked.length} requests`;
    }
    const readySet = new Set(ready);
    const firstOther = asked.findIndex(pr => !readySet.has(pr));
    const lastReady = asked.reduce((last, pr, i) => readySet.has(pr) ? i : last, -1);
    if (firstOther !== -1 && firstOther < lastReady) {
      return `liveContext C1/U1 expected every ready PR before any other PR; observed other PR ${asked[firstOther]} at ${firstOther} before ready PR ${asked[lastReady]} at ${lastReady}`;
    }
    for (const capacity of [150, 340]) {
      const prefix = asked.slice(0, capacity);
      const missing = ready.filter(pr => !prefix.includes(pr));
      if (missing.length) {
        return `liveContext E1 expected all ${READY_COUNT} ready PRs in first ${capacity} of ${all.length}; observed ${READY_COUNT - missing.length} ready`;
      }
    }
    return null;
  } finally {
    live.close();
  }
}

/** Measure the real shipped entry (`liveContext` -> `runTick` -> `liveOrderedFactsRead`) in an isolated HOME/stateDir. */
export function measureLiveEntry(root: string, seed: number): string | null {
  const home = join(root, 'home');
  const stateDir = join(home, '.elanous');
  const repo = join(home, 'elanous-hq', 'repo.git');
  const greenDir = join(home, 'elanous-hq', 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN');
  for (const dir of [repo, greenDir, join(stateDir, 'review-results'), join(butlerHome(stateDir))]) {
    mkdirSync(dir, { recursive: true });
  }
  const git = (...args: string[]) => execFileSync(
    'git',
    ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  git('add', 'base.txt');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');

  const offset = seed * 1000;
  const ready = Array.from({ length: READY_COUNT }, (_, i) => 10001 + offset + i);
  const other = Array.from({ length: OTHER_COUNT }, (_, i) => 30001 + offset + i);
  const all = [...ready, ...other];

  // Create one merged commit per PR via fast-import so `git log origin/main` finds every merged PR quickly.
  const importStream = all.map((pr, idx) => {
    const msg = `part ${pr} (#${pr})\n`;
    return [
      `commit refs/heads/main`,
      `mark :${idx + 1}`,
      `committer sim <sim@example.invalid> ${1700000000 + idx} +0000`,
      `data ${Buffer.byteLength(msg)}`,
      msg,
      idx === 0 ? `from ${base}` : `from :${idx}`,
      '',
    ].join('\n');
  }).join('\n');
  execFileSync('git', ['-C', repo, 'fast-import', '--quiet'], { input: importStream, encoding: 'utf8' });
  const tip = git('rev-parse', 'refs/heads/main');
  git('update-ref', 'refs/remotes/origin/main', tip);

  const heads = new Map<number, string>();
  const logLines = git('log', 'origin/main', '--format=%H\t%s').split('\n');
  for (const line of logLines) {
    const [sha, subject] = line.split('\t');
    const m = /\(#(\d+)\)/.exec(subject ?? '');
    if (m && sha) heads.set(Number(m[1]), sha);
  }

  writeFileSync(
    join(butlerHome(stateDir), 'pr-meta.json'),
    JSON.stringify(Object.fromEntries(all.map(pr => [
      pr,
      { head: heads.get(pr) ?? tip, files: ['src/change.ts'], title: `C-${pr}`, body: `칸: C-${pr}`, headRef: `b${pr}` },
    ]))),
  );

  for (const pr of ready) {
    const head = heads.get(pr)!;
    writeFileSync(
      join(stateDir, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`),
      JSON.stringify({ reviewed: true, headCommit: head, verdict: 'pass', coreClear: true, mustFix: [], findings: [] }) + '\n',
    );
    const receiptDir = join(greenDir, `${pr}-${head.slice(0, 12)}-sim`);
    mkdirSync(receiptDir, { recursive: true });
    writeFileSync(
      join(receiptDir, 'receipt.json'),
      JSON.stringify({
        pr, head, measuredOn: base, servers: ['sim'], tests: ['src/change.test.ts'], scenes: [],
        host: 'sim', focused: ['src/change.test.ts'], status: 'LIGHT_PASS_NOT_FULL_GATE',
        steps: [{ name: 'focused', exit: 0 }],
      }),
    );
  }

  const script = `import { runLiveEntry } from ${JSON.stringify(import.meta.url)};
const diff = await runLiveEntry(process.env.ELANOUS_STATE_DIR, ${JSON.stringify(ready)}, ${JSON.stringify(other)});
console.log(JSON.stringify({ diff }));
process.exit(0);`;
  const child = spawnSync(process.execPath, ['-e', script], {
    cwd: repo,
    env: {
      ...process.env,
      HOME: home,
      ELANOUS_STATE_DIR: stateDir,
      ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_PREGATE_GREEN_DIR: greenDir,
    },
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (child.status !== 0) {
    return `liveContext child exited ${child.status}: ${(child.stderr || child.stdout || '').trim().slice(-600)}`;
  }
  return parseLiveEntryOutput(child.stdout);
}

/** Only an explicit null is success; missing or malformed child output is a failure. */
export function parseLiveEntryOutput(stdout: string): string | null {
  const lastLine = stdout.trim().split('\n').at(-1) ?? '';
  try {
    const result: unknown = JSON.parse(lastLine);
    if (result && typeof result === 'object' && 'diff' in result) {
      const diff = result.diff;
      if (diff === null) return null;
      if (typeof diff === 'string' && diff.trim()) return diff;
    }
  } catch {
    // Report malformed JSON as a failed measurement below.
  }
  return `liveContext child returned invalid output: ${lastLine.slice(-400) || '(empty)'}`;
}
