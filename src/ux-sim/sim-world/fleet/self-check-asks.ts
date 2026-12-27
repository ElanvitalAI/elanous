// BODY-WRAP-ASKS — 12-23: 292 findings on 134 pull requests that failed their first review. Four shapes were not asked for before the pull
// request opened: another user of the same function (33 %), two at once or late (12 %), an old or foreign value (12 %).
// Real: the check command on a git folder with its own tests, the shipped list of asks, the receipt. Given: a small product.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { selfCheckHere } from '../../../worker/self-check-here.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BASE = {
  'src/total.ts': 'export const total = (rows: number[]): number => rows.length;\n',
  'src/bill.ts': "import { total } from './total';\nexport const bill = (rows: number[]): string => `${total(rows)} won`;\n",
  'src/report.ts': "import { total } from './total';\n/** total is a count here */\nexport const report = (rows: number[]): string => `${total(rows)} rows`;\n",
  // the same word in a file that has a function of its own by that name
  'src/other.ts': 'const total = 3;\nexport const other = total + 1;\n',
};
const FIX = 'rows.reduce((a, b) => a + b, 0)';
const BILL = "import { expect, test } from 'bun:test';\nimport { bill } from './bill';\ntest('a bill adds up', () => { expect(bill([2, 5])).toBe('7 won'); });\n";
const REPORT = "import { expect, test } from 'bun:test';\nimport { report } from './report';\ntest('a report counts', () => { expect(report([2, 5])).toBe('2 rows'); });\n";
const NONE = { unread: 'the change reads no file and no network', stuck: 'the change adds no loop over items', race: 'a pure function, nothing else can write its rows', stale: 'nothing is kept between two calls' };
const CALLERS = { 'src/bill.ts#bill': 'test: src/bill.test.ts', 'src/report.ts#report': 'test: src/report.test.ts' };
interface Evidence { readonly none?: Record<string, string>; readonly callers?: Record<string, string> }
async function check(root: string, name: string, e: Evidence, more: Record<string, string> = {}, before: Record<string, string> = {}) {
  const dir = join(root, name), out = join(root, 'receipts'), put = (f: string, t: string) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); };
  mkdirSync(dir, { recursive: true });
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q'); for (const [f, t] of Object.entries({ ...BASE, ...before })) put(f, t); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
  put('src/total.ts', `export const total = (rows: number[]): number => ${FIX};\n`); put('src/bill.test.ts', BILL); put('src/report.test.ts', REPORT); for (const [f, t] of Object.entries(more)) put(f, t);
  git('add', '.'); git('commit', '-qm', 'a bill adds up'); const head = git('rev-parse', 'HEAD'), file = join(root, `${name}.json`), at = join(out, head, '7-self-check.json');
  writeFileSync(file, JSON.stringify({ run: ['src/bill.test.ts'], cuts: [{ proves: 'fix', file: 'src/total.ts', was: FIX, now: 'rows.length' }], none: NONE, callers: CALLERS, ...e }));
  const r = await selfCheckHere({ cwd: dir, base, file, pr: 7, out });
  return { ...r, head, left: existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')) as { head: string; cuts: { exit: number }[] } : null };
}
type Got = Awaited<ReturnType<typeof check>>;
const without = (k: keyof typeof NONE) => ({ none: Object.fromEntries(Object.entries(NONE).filter(([n]) => n !== k)) });
/** The report stays a count: total takes what it adds up from its caller. */
const HELD = { 'src/total.ts': `export const total = (rows: number[], sum = false): number => sum ? ${FIX} : rows.length;\n`, 'src/bill.ts': BASE['src/bill.ts'].replace('total(rows)', 'total(rows, true)') };
const CASES: Record<string, { title: string; run(root: string): Promise<Got>; ok(r: Got): boolean }> = {
  'CALLER-LEFT-OUT': { title: 'A fix that names only the caller it was made for is sent back with the one it forgot', run: r => check(r, 'left', { callers: { 'src/bill.ts#bill': CALLERS['src/bill.ts#bill'] } }), ok: r => !!r.no?.includes('1 of 2 places') && r.no.includes('- "src/report.ts#report" uses total') && !r.no.includes('- "src/other.ts') && !r.left },
  'CALLER-BROKEN': { title: 'The test named for the other caller is run, and it is red: the fix broke that caller', run: r => check(r, 'broken', {}), ok: r => !!r.no?.includes('the tests that you named for `callers` are not green') && r.no.includes('a report counts') && !r.left },
  'CALLER-WAVED': { title: '«It is fine» is no answer for a caller', run: r => check(r, 'waved', { callers: { ...CALLERS, 'src/report.ts#report': 'same: it is fine' } }), ok: r => !!r.no?.includes('you said: same: it is fine') && !r.left },
  'NO-RACE': { title: 'Nothing said about two at once or a late one: sent back', run: r => check(r, 'race', without('race')), ok: r => !!r.no?.includes('no cut for «race» and no reason in `none`') && !r.left },
  'NO-STALE': { title: 'Nothing said about an old or foreign value: sent back', run: r => check(r, 'stale', without('stale')), ok: r => !!r.no?.includes('no cut for «stale» and no reason in `none`') && !r.left },
  'METHOD-CALLER': { title: 'A fix inside a method finds who calls the method, also in a file that never writes the name of the class', run: r => check(r, 'method', { callers: {} }, {
    'src/total.ts': `${BASE['src/total.ts'].replace('rows.length', FIX)}export class Till {\n  add(rows: number[]): number {\n    return total(rows) + 0;\n  }\n  close(): number {\n    return 0;\n  }\n}\nexport const till = new Till();\n` }, {
    'src/total.ts': `${BASE['src/total.ts']}export class Till {\n  add(rows: number[]): number {\n    return total(rows);\n  }\n  close(): number {\n    return 0;\n  }\n}\nexport const till = new Till();\n`,
    'src/shop.ts': "import { till } from './total.js';\nexport const sell = (): number => till.add([1]);\nexport const shut = (): number => till.close();\n" }),
    ok: r => !!r.no?.includes('- "src/shop.ts#sell" uses Till.add') && !r.no.includes('#shut') && !r.left },
  'CHANGED-WHILE-IT-RAN': { title: 'A file of the folder changes while the check runs: it leaves no receipt', run: r => check(r, 'moved', {}, { ...HELD,
    'src/bill.test.ts': `${BILL}require('node:fs').writeFileSync(${JSON.stringify(join(r, 'moved', 'src/other.ts'))}, 'export const other = 5;\\n');\n` }), ok: r => r.no === null && !r.left && !!r.why?.includes('changed while the check ran') },
  'ALL-ANSWERED': { title: 'A fix that holds for both callers passes, and the runner leaves the receipt of this head', run: r => check(r, 'held', {}, HELD), ok: r => r.no === null && r.left?.head === r.head && r.left.cuts.length === 1 && r.left.cuts[0]!.exit !== 0 && r.report.includes('src/report.ts#report uses total') },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = async (name: string, root: string): Promise<string | null> => { const r = await CASES[name]!.run(root); return CASES[name]!.ok(r) ? null : JSON.stringify({ no: r.no, left: r.left, why: r.why, report: r.report }); };
export const simWorldScenarios: SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `BODY-WRAP-ASKS-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = await redOf(name, ctx.universeRoot); ctx.recorder.event('body-wrap-asks', { ok: !red }); return red ? simWorldFailure('the check answers differently', red) : { ok: true }; } }));
