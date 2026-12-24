// TRIAGE-CLOSES-WHAT-IS-ON-MAIN (12-23: #51690, #50750, #50989 and nine more stood open although their work was on main; an agent closed them
// by hand). A real origin, the real facts command, the real triage step; only GitHub is a recorder.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { triageFleetStep } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, type TriagePr } from '../../../kit/pr-aging/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BASE = 'first\nsecond\nthird\n';
/** What each PR does to the file `text` of the base, and what main holds afterwards. */
function repository(root: string) {
  const cwd = join(root, 'clone'), origin = join(root, 'origin.git');
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '--bare', origin); git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'SimKit'], ['user.email', 'sim@example.invalid'], ['commit.gpgSign', 'false']] as const) git('config', k, v);
  git('remote', 'add', 'origin', origin);
  const put = (file: string, value: string) => { mkdirSync(dirname(join(cwd, file)), { recursive: true }); writeFileSync(join(cwd, file), value); };
  const branch = (n: number, file: string, value: string, run = false) => { git('checkout', '-qb', `p${n}`, 'main'); put(file, value); if (run) chmodSync(join(cwd, file), 0o755); git('add', '.'); git('commit', '-qm', `change ${n}`); git('checkout', '-q', 'main'); };
  for (const f of ['text', 'tool', 'same', 'half', 'gone', 'src/billing.ts', 'customer']) put(f, BASE);
  git('add', '.'); git('commit', '-qm', 'base');
  branch(1, 'text', 'first\nsecond changed\nthird\n');          // landed inside a larger change of the same lines
  branch(2, 'half', 'first\nsecond changed\nand more\nthird\n'); // half of it is on main
  branch(3, 'gone', 'first\nthird changed\n');                  // main kept the line this one removes
  branch(4, 'fresh', 'a new file\n');                           // 4, 5 and 6 are one commit
  branch(7, 'src/billing.ts', 'first\nsecond changed\nthird\n'); // money: a person closes it
  branch(8, 'customer', 'first\nsecond changed\nthird\n');       // named for a customer: a person closes it
  branch(9, 'other', 'work that is nowhere else\n');
  branch(10, 'tool', 'first\nsecond changed\nthird\n', true); // main has the lines, not the right to run it
  branch(11, 'same', 'first\nsecond changed\nthird\n');       // main holds the very file
  // Customer work landed exactly; the cleanup fast path must still leave it to a person.
  git('cherry-pick', 'p8'); git('commit', '--amend', '-qm', 'Customer work (CUSTOMER-CELL) (#900)');
  const landed = 'first of all\nsecond changed\nthird\nfourth\n';
  for (const f of ['text', 'tool', 'src/billing.ts', 'customer']) put(f, landed);
  put('same', 'first\nsecond changed\nthird\n');
  put('half', 'first of all\nsecond changed\nthird\n'); put('gone', 'first\nsecond\nthird changed\n');
  git('add', '.'); git('commit', '-qm', 'Larger change (BIG-CELL) (#900)');
  const from = (n: number) => n === 5 || n === 6 ? 4 : n, ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  git('push', '-q', 'origin', 'main', ...ids.map(n => `p${from(n)}:refs/pull/${n}/head`));
  return { cwd, ids, head: (n: number) => git('rev-parse', `p${from(n)}`), main: git('rev-parse', '--short', 'main') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIAGE-CLOSES-WHAT-IS-ON-MAIN', title: 'A PR whose lines are all on main is closed with the commit that brought them, one of three equal PRs stays, and money and customer PRs wait for a person',
  async run(ctx) {
    const root = ctx.universeRoot, repo = repository(root), home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const queue = join(home, 'queue'); writeFileSync(queue, '5|queued\n');
    const now = Date.parse('2026-12-23T00:00:00Z'), closed = new Map<number, string>();
    const run = async (ids: number[], hours: number, inventory = false) => {
      const inputs: TriagePr[] = ids.map(pr => ({ pr, head: repo.head(pr), headRef: `fleet/p${pr}`, base: 'main', title: pr === 8 ? 'Customer pack (CUSTOMER-CELL)' : `Change ${pr}`, draft: false, held: false, labels: [],
        files: [pr === 7 ? 'src/billing.ts' : `f${pr}`], green: null, olderReceipt: false, redSteps: [], landRefusals: [], headAt: { at: now - 90 * 3_600_000, source: 'commit' }, ...(pr === 8 ? { reviewFail: false } : {}), cell: null }));
      await triageFleetStep({ stateRoot: root }, inputs.map(p => ({ ...p, createdAt: undefined, number: p.pr, state: 'OPEN' as const, files: [...p.files!], labels: [], author: 'OP', authorLogin: 'joosung80' })), inputs, livePrTriagePolicy()!,
        new Date(now + hours * 3_600_000), { enabled: true, force: true, started: Date.now(), ...(inventory ? { inventory } : {}) }, {
          close(n, comment) { closed.set(n, comment); return { ok: true }; },
          ready: () => ({ ok: false }), alive: () => false, incidents: () => null, notifySuperseded: () => ({ ok: true }),
        }, { queue, board: [], decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }), judge: { dispatch: () => ({ ok: false }), readOut: () => null },
          route: command => ({ status: 'ok', host: 'fixture', exitCode: 0, stdout: execFileSync('sh', ['-c', command], { cwd: repo.cwd, encoding: 'utf8', env: { ...process.env, HOME: root } }) }) });
    };
    // The readiness paths of the facts command start at $HOME: the clone stands at the first of them.
    const { loadReadinessPolicy } = await import('../../../kit/host-readiness/index.js');
    const at = join(root, loadReadinessPolicy().repoPaths[0]!); mkdirSync(dirname(at), { recursive: true });
    execFileSync('ln', ['-s', repo.cwd, at]);
    await run(repo.ids, 0);
    const first = [...closed.keys()].sort((a, b) => a - b);
    ctx.recorder.event('triage.closed', { first, why: closed.get(1) });
    // #1 by its lines; #11 by its file; #4 and #6 are the commit of #5, which is in the check line.
    if (first.join() !== '1,4,6,11') return simWorldFailure(`closed ${first.join()} instead of 1,4,6,11`, JSON.stringify(JSON.parse(readFileSync(join(home, 'pr-triage-fleet.json'), 'utf8')).rows));
    if (!closed.get(1)!.includes(`text: ${repo.main} #900`)) return simWorldFailure('the comment does not name the commit and PR that brought the file', closed.get(1));
    if (!closed.get(4)!.includes('#5 is open at the same commit')) return simWorldFailure('the comment does not name the PR that stays', closed.get(4));
    // Nobody waits in the check line: the one opened first stays.
    closed.clear(); writeFileSync(queue, '');
    await run([4, 5, 6], 100);
    if ([...closed.keys()].sort().join() !== '5,6') return simWorldFailure('the PR opened first did not stay', [...closed.keys()].join());
    // The closes so far are on one list, and at the count of the ops value they stop until somebody has read them.
    const book = join(home, 'pr-triage-on-main.jsonl'), lines = readFileSync(book, 'utf8').trim().split('\n');
    if (lines.length !== 5) return simWorldFailure('the list of closes is not whole', lines.join('\n'));
    writeFileSync(book, '{}\n'.repeat(20)); closed.clear();
    await run([1, 11], 200);
    // What git itself says is on main never waits for that reading.
    if ([...closed.keys()].join() !== '11') return simWorldFailure('past the count only the PR that git finds on main may close', [...closed.keys()].join());
    // A body that sorts the backlog gets the ordinary pull request to read and neither the customer's nor the one about money.
    const conductor = join(root, 'loop-agents', 'fleet-conductor'), at400 = new Date(now + 400 * 3_600_000).toISOString(); mkdirSync(conductor, { recursive: true });
    writeFileSync(join(conductor, 'candidates.json'), JSON.stringify({ at: at400, capacity: { room: 5, queued: 0 } })); writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({ goals: {} }));
    await run([7, 8, 9], 400, true);
    const given = readdirSync(conductor, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && f.name !== 'candidates.json').map(f => readFileSync(join(f.parentPath, f.name), 'utf8')).join('\n');
    if (![7, 8, 9].every(n => given.includes(repo.head(n)) === (n === 9))) return simWorldFailure('a pull request kept for a person was given to a body', given.slice(0, 1500));
    ctx.recorder.event('simkit.metric', { closed: first.length });
    return { ok: true };
  },
}];
