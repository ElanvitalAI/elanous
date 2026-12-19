// Replay the December 9 false positive with a real Git origin and isolated mission outputs.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageFleetStep } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, type TriagePr } from '../../../kit/pr-aging/index.js';
import { fleetFactsCommand, parseFleetFacts } from '../../../kit/pr-aging/fleet-triage.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function repository(root: string) {
  const cwd = join(root, 'clone');
  const origin = join(root, 'origin.git');
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '--bare', origin);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'SimKit');
  git('config', 'user.email', 'sim@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('remote', 'add', 'origin', origin);
  const put = (file: string, value: string) => writeFileSync(join(cwd, file), value + '\n');
  const commit = (title: string) => { git('add', '.'); git('commit', '-qm', title); };
  put('b', 'base'); commit('base');
  for (const [n, file, value] of [[1,'a','landed'],[2,'c','same'],[3,'c','same'],[4,'b','conflict'],[5,'d','recent']] as const) {
    git('checkout', '-qb', 'p' + n, 'main');
    put(file, value); commit('change ' + n);
  }
  git('checkout', '-q', 'main');
  put('a', 'landed'); put('b', 'main'); commit('combined');
  put('d', 'recent'); commit('recent');
  put('d', 'changed again'); commit('later');
  git('push', '-q', 'origin', 'main', ...[1,2,3,4,5].map(n => 'p' + n + ':refs/pull/' + n + '/head'));
  git('update-ref', 'refs/prtriage/6', 'p1'); // stale cache, no longer on origin
  const stdout = execFileSync('sh', ['-c', fleetFactsCommand(cwd, [1,2,3,4,5,6], 21)], { cwd, encoding: 'utf8' });
  return { stdout, head: (n: number) => git('rev-parse', 'p' + n) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-TRIAGE-FLEET-ORGAN', title: 'Remote facts and bounded read-only PR judges',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const queue = join(home, 'queue');
    writeFileSync(queue, '9|queued\n');
    const now = Date.parse('2026-12-17T00:00:00Z');
    writeFileSync(join(home, 'ledger.jsonl'), JSON.stringify({ pr: 10, event: 'landing', at: '2026-12-17T00:00:00Z' }) + '\n');
    const repo = repository(root);
    const facts = parseFleetFacts(repo.stdout);
    if (facts.size !== 5 || facts.has(6) || !facts.get(1)?.inMain || facts.get(1)?.patchIdInMain ||
        !facts.get(4)?.conflict || !facts.get(5)?.patchIdInMain || facts.get(5)?.inMain)
      return simWorldFailure('Expected tree-only #1, conflict #4, patch-only #5 and missing #6');
    const ids = Array.from({ length: 80 }, (_, i) => i + 1);
    const heads = ids.map(n => n <= 5 ? repo.head(n) : n === 6 ? repo.head(1) : n.toString(16).padStart(40, '0'));
    const extra = [7,8,9,10,11,12,13,14,15,16].map(n =>
      ['F', n, n === 7 ? 'a'.repeat(40) : heads[n-1], 'b'.repeat(40), n === 8 ? 0 : 1, '-', 0, n === 8 ? 0 : 1, 0].join('\t'));
    const closed: number[] = [], prompts: string[] = [];
    const comments: string[] = [];
    const policy = livePrTriagePolicy()!;
    const run = async (hours: number, numbers: number[], status: 'ok' | 'host-refused' | 'failed') => {
      const inputs: TriagePr[] = numbers.map(pr => ({
        pr, head: hours && pr === 18 ? 'e'.repeat(40) : heads[pr-1]!, headRef: pr === 15 ? 'personal/work' : 'fleet/p' + pr,
        base: pr === 12 ? 'fleet/p11' : 'main', title: 'Change ' + pr, draft: false, held: pr === 14,
        labels: pr === 13 || (hours && pr === 19) ? ['elanous:keep'] : [],
        files: [pr === 2 || pr === 3 ? 'c' : 'file' + pr], green: null, olderReceipt: false, redSteps: [], landRefusals: [],
        headAt: { at: now - 90 * 3600000, source: 'commit' }, cell: pr === 3 || pr === 4 ? { id: 'DEC-09', status: 'working' } : null,
      }));
      const prs = inputs.map(({ createdAt: _ms, ...p }) => ({ ...p, number: p.pr, state: 'OPEN' as const, files: [...p.files!], labels: [...p.labels], author: 'OP', authorLogin: p.pr === 16 ? 'human' : 'joosung80' }));
      await triageFleetStep({ stateRoot: root }, prs, inputs, policy, new Date(now + hours * 3600000),
        { enabled: true, force: true, started: Date.now() }, {
          close(n, comment) { closed.push(n); comments.push(comment); return { ok: true }; },
          ready: () => ({ ok: false }), alive: () => false, incidents: () => null, notifySuperseded: () => ({ ok: true }),
        }, { queue, board: [], decide: () => ({ choice: 'keep', rationale: 'distinct', confidence: 1 }),
          route: command => {
            if (!command.includes('--since=21.days')) throw new Error('Wrong main history window');
            return { status, host: 'fixture', exitCode: status === 'ok' ? 0 : 4, stdout: repo.stdout + extra.join('\n') };
          },
          judge: {
            dispatch(prompt) { prompts.push(prompt); return { ok: true, missionId: 'judge-' + prompts.length }; },
            readOut(job) {
              if (job.missionId !== 'judge-1') return null;
              return '[{"pr":17,"verdict":"close"},{"pr":18,"verdict":"close"},{"pr":19,"verdict":"close"},{"pr":20,"verdict":"keep"},{"pr":21,"verdict":"rework"}]';
            },
          },
        });
      return JSON.parse(readFileSync(join(home, 'pr-triage-fleet.json'), 'utf8'));
    };
    const first = await run(0, ids, 'ok');
    ctx.recorder.event('triage.first', { closed: [...closed], batches: prompts.length, facts: first.facts });
    if (closed.join() !== '1,2,5' || first.rows.some((r: {pr:number; cls:string}) => [3,4].includes(r.pr) && r.cls === 'dup-patch'))
      return simWorldFailure('Unexpected fact closes: ' + closed);
    if (prompts.length !== 3 || prompts.some(p => !p.includes('read-only') || !p.includes('Do NOT push') || p.split('\n').filter(l => l.startsWith('{"pr":')).length !== 20) ||
        !first.acts.some((a: {why:string}) => a.why.includes('(agy)'))) return simWorldFailure('Expected three read-only agy batches of 20');
    const second = await run(1, [1,17,18,19,20,21], 'host-refused');
    if (closed.join() !== '1,2,5,17' || second.facts.n !== 0 || comments.some((c,i) => !c.includes('gh pr reopen ' + [1,2,5,17][i])))
      return simWorldFailure('Unsafe close, missing reopening command, or lost verdict: ' + closed);
    await run(72, [1,20,21], 'failed');
    if (closed.length !== 4 || prompts.some((p,i) => i >= 3 && /"pr":2[01],/.test(p))) return simWorldFailure('Early rejudgment or failed fetch accepted');
    await run(73, [20,21], 'failed');
    const last = prompts.at(-1)!;
    if (!last.includes('"pr":20,') || !last.includes('"pr":21,')) return simWorldFailure('Missing rejudgment at 72 hours');
    ctx.recorder.event('simkit.metric', { closed: closed.length, batches: prompts.length });
    return { ok: true };
  },
}];
