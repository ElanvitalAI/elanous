// SIM-WORLD land · LAND-CUSTOMER-NAME-HOLD (CUSTOMER-NAME-SCRUB) — no customer name lands on main.
// Done when: (1) a car whose BRANCH commit messages name a customer from the out-of-git list is not held and lands, and main's squash
//   commit (the train-written message: title · summary · cell · PR) carries no name; (2) a car whose added lines name a customer is held
//   «customer-name: diff customer #1 …» (the name never echoed) and not landed; a NEW commit that drops the line (no history rewrite)
//   lands; (3) a PR title naming a customer is held; with no list, nothing is held.
// Real: git (a scratch repo · squash merge with the train message) · kit/customer-name-guard · squash-message · vetoFor · decide. Fictional names.
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { cachedNameGuard, parseDenylist } from '../../../kit/customer-name-guard/index.js';
import { trainSquashMessage } from '../../../kit/customer-name-guard/squash-message.js';
import { decide, vetoFor, type Facts, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-CUSTOMER-NAME-HOLD',
  title: 'Branch commit messages never reach main · a car whose title or added lines name a customer is held «customer-name»',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'name-hold'); const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const g = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 's@x', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 's@x' } });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const commit = (file: string, text: string, message: string) => { writeFileSync(join(repo, file), text); g('add', '.'); g('commit', '-q', '-m', message); return g('rev-parse', 'HEAD'); };
    g('init', '-q', '-b', 'main'); commit('a.ts', 'export const a = 1;\n', 'base');
    const main = g('rev-parse', 'HEAD');
    // car 1: the name only in a branch commit message
    g('checkout', '-q', '-b', 'car1'); const car1 = commit('b.ts', 'export const b = 2;\n', 'refactor: split parts\n\nThe Acmeco rehearsal named this file.');
    // car 2: the name in an added line, then a new commit that drops it (no rewrite)
    g('checkout', '-q', main); g('checkout', '-q', '-b', 'car2');
    const car2 = commit('c.ts', '// Acmeco rehearsal\nexport const c = 3;\n', 'chore: c');
    const car2fixed = commit('c.ts', 'export const c = 3;\n', 'chore: drop the note');
    g('checkout', '-q', 'main');
    const list = join(root, 'customer-names.txt'); writeFileSync(list, '# fictional\nAcmeco\n');
    const names = parseDenylist('Acmeco\n');
    const read = (car: { head: string }) => ({ added: g('diff', '--unified=0', `${main}...${car.head}`).split('\n') });
    const guard = cachedNameGuard({ listPath: list, cacheDir: join(root, 'cache'), read });
    const unguarded = cachedNameGuard({ listPath: join(root, 'absent.txt'), cacheDir: join(root, 'cache2'), read });
    const org = join(root, 'org.yaml'); writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const pr = (number: number, head: string, title: string, files: string[]): PrInfo => ({ number, head, base: 'main', draft: false, state: 'OPEN', title, author: 'OP', files, labels: [],
      body: '**S** — the parts split for the Acmeco rehearsal.\n\n칸: SIM-CELL-1\n' });
    const land = (p: PrInfo, nameGuard: typeof guard) => {
      const hold = vetoFor({ org: undefined, judHold: () => null, nameGuard } as never, {}, p);
      const facts: Facts = { org: { path: org }, pr: p, receipt: { dir: root, head: p.head, host: 'worker', focused: ['x.test.ts'], rawDir: root }, olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold, security: [], landedBefore: false };
      return { hold, action: decide(facts).action };
    };
    const p1 = pr(1, car1, 'refactor: split parts', ['b.ts']);
    const seen = {
      noList: land(pr(2, car2, 'chore: c', ['c.ts']), unguarded),
      branchMessage: land(p1, guard),
      addedLine: land(pr(2, car2, 'chore: c', ['c.ts']), guard),
      addedLineFixed: land(pr(2, car2fixed, 'chore: c', ['c.ts']), guard),
      title: land(pr(3, car1, 'refactor: Acmeco parts', ['b.ts']), guard),
    };
    // land car 1 the way the train does: squash with the train-written message
    const msg = trainSquashMessage(p1, names);
    g('merge', '-q', '--squash', car1); g('commit', '-q', '-m', msg.subject, '-m', msg.body);
    const mainMessage = g('log', '-1', '--format=%B');
    ctx.recorder.event('customer-name-hold', { ...seen, mainMessage });
    const failures: string[] = [];
    const named = /acmeco/iu;
    if (seen.noList.action !== 'land') failures.push('without a list the car should land as before (the pre-guard path)');
    if (seen.branchMessage.hold !== null || seen.branchMessage.action !== 'land') failures.push(`a name only in a branch commit message must not hold: ${JSON.stringify(seen.branchMessage)}`);
    if (named.test(mainMessage) || !mainMessage.includes('refactor: split parts (#1)') || !mainMessage.includes('칸: SIM-CELL-1')) failures.push(`main's squash message: ${JSON.stringify(mainMessage)}`);
    if (seen.addedLine.hold !== 'customer-name: diff customer #1 — rename the PR title / drop the name from the added lines (a new commit · no history rewrite)' || seen.addedLine.action === 'land')
      failures.push(`a named added line was not held: ${JSON.stringify(seen.addedLine)}`);
    if (seen.addedLineFixed.hold !== null || seen.addedLineFixed.action !== 'land') failures.push(`a new commit dropping the line did not land: ${JSON.stringify(seen.addedLineFixed)}`);
    if (!seen.title.hold?.startsWith('customer-name: title customer #1') || seen.title.action === 'land') failures.push(`a named title was not held: ${JSON.stringify(seen.title)}`);
    if (named.test(JSON.stringify(seen))) failures.push('a hold reason echoed the name');
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('; ') } : { ok: true };
  },
}];
