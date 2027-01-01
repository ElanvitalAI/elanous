// The shipped pass (kit/home-ledger) over two made-up machines: only what the machines answer is synthetic. Five things a home can
// show: a new folder with a known process inside, one nobody can be named for, one of the person's own, one of another tool's, and one
// that disappears. Then a machine that gives no answer, and the switch at 0.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHomeLedgerPolicy, type HomeLedgerLine } from '../../../kit/home-ledger/index.js';
import { homeLedgerTick, readHomeLedger, type HomeLedgerDeps, type HomeLedgerHost } from '../../../kit/home-ledger/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY = (on: 0 | 1) => parseHomeLedgerPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/home-ledger.yaml'), 'utf8').replace(/^on: 0$/mu, `on: ${on}`));
const HOME = '/Users/somebody';
const entry = (name: string, kind: 'Directory' | 'Regular File', made: string): string => ['E', name, kind, String(Date.parse(made) / 1000), String(Date.parse(made) / 1000), '64'].join('\t');
const listing = (rows: string[]): string => [...rows, 'END'].join('\n');
const OLD = '2026-11-02T00:00:00Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOME-LEDGER-NAMES-THE-MAKER',
  title: 'What appears outside the Elanous root on an own machine is counted, its maker is named and told once; nothing is moved',
  async run(ctx) {
    const state = join(ctx.universeRoot, 'state');
    mkdirSync(state, { recursive: true });
    const one: HomeLedgerHost = { host: 'sim-one', hq: false }, two: HomeLedgerHost = { host: 'sim-two', hq: false };
    const told: { line: HomeLedgerLine; from: string }[] = [];
    const asked: string[] = [];
    const toldCount = (): number => told.length;
    let now = new Date('2027-01-01T00:00:00Z');
    let answer: (host: string, script: string) => { status: number | null; stdout: string } = () => ({ status: null, stdout: '' });
    const deps = (on: 0 | 1): HomeLedgerDeps => ({
      policy: POLICY(on), hosts: [one, two], now: () => now, allowed: new Set(['elanous', '.claude', 'fleet-work']),
      ask: async (h, script) => { asked.push(`${h.host}:${script.includes('ps -axo') ? 'detail' : 'listing'}`); return answer(h.host, script); },
      tell: (line, from) => { told.push({ line, from }); },
      heldAtHq: commit => commit === 'a'.repeat(40),
    });
    const base = [entry('elanous', 'Directory', OLD), entry('.claude', 'Directory', OLD), entry('Documents', 'Directory', OLD), entry('.zshrc', 'Regular File', OLD), entry('old-bench', 'Directory', OLD)];

    // 0 — the switch at 0: no machine is asked.
    const off = await homeLedgerTick(state, deps(0));
    if (off.on !== 0 || asked.length !== 0 || toldCount() !== 0) return simWorldFailure('with the switch at 0 no machine may be asked', JSON.stringify({ off, asked }));

    // 1 — the first reading is the baseline: what lay there is written down, nobody is told.
    answer = () => ({ status: 0, stdout: listing(base) });
    const first = await homeLedgerTick(state, deps(1));
    const firstOne = first.hosts['sim-one'];
    if (!firstOne?.read || firstOne.oursOutside !== 1 || firstOne.new24h !== 0 || toldCount() !== 0 || asked.some(a => a.endsWith('detail')))
      return simWorldFailure('the first reading counts the old folder (1 / 0), tells nobody and asks for no process table', JSON.stringify({ first, told, asked }));

    // 2 — four new names on sim-one. A process of a hand works inside one of them.
    now = new Date('2027-01-01T00:05:00Z');
    const made = '2027-01-01T00:03:00Z';
    const grown = [...base, entry('scratch-x', 'Directory', made), entry('mystery', 'Directory', made), entry('Movies', 'Directory', made), entry('.zcompdump.sim.4411', 'Regular File', made)];
    const detail = [`HOME ${HOME}`, 'P 100 1 /bin/zsh', 'P 200 100 /usr/local/bin/bun', 'L p100', `L n${HOME}/elanous-hq/hands/HAND-7/work`, 'L p200', `L n${HOME}/scratch-x/build`,
      `G scratch-x\t${'a'.repeat(40)}`, 'END'].join('\n');
    asked.length = 0;
    answer = (host, script) => (host === 'sim-two' ? { status: 0, stdout: listing(base) } : { status: 0, stdout: script.includes('ps -axo') ? detail : listing(grown) });
    const second = await homeLedgerTick(state, deps(1));
    const rows = readHomeLedger(state).rows.filter(r => r.host === 'sim-one');
    const row = (name: string) => rows.find(r => r.path === `~/${name}`);
    ctx.recorder.event('home-ledger.second', { hosts: second.hosts, told: told.map(t => ({ to: t.line.to, body: t.line.body })), asked });
    const secondOne = second.hosts['sim-one'];
    if (!secondOne?.read || secondOne.oursOutside !== 3 || secondOne.new24h !== 2) return simWorldFailure('sim-one must read 3 ours outside the root, 2 of them new', JSON.stringify(second.hosts));
    if (asked.filter(a => a === 'sim-one:detail').length !== 1 || asked.includes('sim-two:detail')) return simWorldFailure('only the machine with a new name is asked for its processes, once', JSON.stringify(asked));
    const known = row('scratch-x'), unknown = row('mystery');
    if (known?.maker !== 'HAND-7' || known.evidence !== 'process-owner' || known.heldAtHq !== true || !known.evidenceLine.includes('bun (pid 200) works inside') || !known.evidenceLine.includes('elanous-hq/hands/HAND-7'))
      return simWorldFailure('the folder with a hand\'s process inside names that hand, with the process as evidence', JSON.stringify(known));
    if (unknown?.maker !== null || unknown.evidence !== 'unknown') return simWorldFailure('a folder nobody works in and no rule fits has an unknown maker', JSON.stringify(unknown));
    if (row('Movies')?.class !== 'person' || row('.zcompdump.sim.4411')?.class !== 'vendor') return simWorldFailure('the person\'s folder and the tool\'s file are listed as theirs', JSON.stringify(rows.map(r => [r.path, r.class])));
    const to = told.map(t => `${t.line.to}:${t.line.refs[1]}`).sort();
    if (JSON.stringify(to) !== JSON.stringify(['HAND-7:path:~/scratch-x', 'OP:path:~/mystery'])) return simWorldFailure('one line to the maker, one to OP for the unknown one, none for the person\'s or the tool\'s', JSON.stringify(to));

    // 3 — the same answer again tells nobody twice; then scratch-x disappears and sim-two gives no answer.
    now = new Date('2027-01-01T00:10:00Z');
    await homeLedgerTick(state, deps(1));
    if (toldCount() !== 2) return simWorldFailure('an entry already in the ledger is not told again', String(toldCount()));
    now = new Date('2027-01-01T00:15:00Z');
    answer = host => (host === 'sim-two' ? { status: null, stdout: '' } : { status: 0, stdout: listing(grown.filter(l => !l.includes('scratch-x'))) });
    const fourth = await homeLedgerTick(state, deps(1));
    const after = readHomeLedger(state).rows;
    const gone = after.find(r => r.host === 'sim-one' && r.path === '~/scratch-x');
    const fourthOne = fourth.hosts['sim-one'], fourthTwo = fourth.hosts['sim-two'];
    if (gone?.goneAt !== '2027-01-01T00:15:00.000Z' || !fourthOne?.read || fourthOne.oursOutside !== 2) return simWorldFailure('the folder that disappeared gets the time it was found gone, and the count falls to 2', JSON.stringify({ gone, fourthOne }));
    if (fourthTwo?.read !== false || after.some(r => r.host === 'sim-two' && r.goneAt) || !fourth.line.includes('sim-two not read'))
      return simWorldFailure('a machine that gives no answer is «not read» and none of its rows is called gone', JSON.stringify({ fourthTwo, line: fourth.line }));
    ctx.recorder.event('done-when', { cell: 'HOME-LEDGER-NAMES-THE-MAKER', synthetic: true, line: fourth.line, pass: true });
    return { ok: true };
  },
}];
