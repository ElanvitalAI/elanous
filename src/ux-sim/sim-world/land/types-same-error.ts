// TYPES-SAME-ERROR — 12-23: main had one type error whose text names the parts of a union. The compiler writes them in another order at every
// run and cuts the text («... 25 more ...»), so sorting the parts cannot make two texts equal. Main's error read as new in 11 PRs, two of them
// the first ones the landing system took. Real: the reading of the compiler's output and the comparison with main. Given: that output.
import { newDiagnostics, normalizeDiagnostics } from '../../../kit/tsc-radius/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FILE = 'src/ux-sim/sim-world/supervisors/COUNCIL.ts';
/** The compiler's own two lines; `parts` = what it showed of the union that time. */
const union = (at: string, parts: string, code = 'TS2352', to = '{ board: string; }') =>
  `${FILE}(${at}): error ${code}: Conversion of type '{ ${parts}; ... 25 more ...; kind?: undefined; } | ... 11 more ... | { ...; }' to type '${to}' may be a mistake because neither type sufficiently overlaps with the other. If this was intentional, convert the expression to 'unknown' first.\n  Type '{ outcome: string; }' is missing the following properties from type '${to}': board`;
const ONE = union('35,17', 'lines?: undefined; decision?: undefined; outcome: string'), AGAIN = union('35,17', 'lines?: undefined; signal?: undefined; orders?: undefined');
const PLAIN = (type: string) => `${FILE}(50,3): error TS2322: Type '${type}' is not assignable to type 'string'.`;
const NO_PROP = (prop: string, type = '{ a: number; }') => `${FILE}(51,3): error TS2339: Property '${prop}' does not exist on type '${type}'.`;
const added = (head: string[], main: string[]): number => newDiagnostics(normalizeDiagnostics(head.join('\n')), normalizeDiagnostics(main.join('\n'))).length;
const CASES: Record<string, [string, () => number, number]> = {
  'OTHER-ORDER': ['Main\'s error with its parts in another order is not new', () => added([AGAIN], [ONE]), 0],
  'MOVED': ['Main\'s error on another line, in another order, is not new', () => added([AGAIN.replace('(35,17)', '(41,17)')], [ONE]), 0],
  'ONE-MORE': ['One more of the same number in the same file is new', () => added([AGAIN, union('60,9', 'at: number')], [ONE]), 1],
  'OTHER-NUMBER': ['Another number in the same file is new, and main\'s own one stays old', () => added([AGAIN, union('60,9', 'at: number', 'TS2345')], [ONE]), 1],
  'OTHER-FILE': ['The same sentence in another file is new', () => added([AGAIN, ONE.replace(FILE, 'src/a.ts')], [ONE]), 1],
  'PLAIN-TYPE': ['An error that quotes simple types is compared by its whole text', () => added([PLAIN('number')], [PLAIN('boolean')]), 1],
  'WHOLE-ORDER': ['A type that is not cut short is compared part by part, in any order', () => added([NO_PROP('foo', '{ b: string; } | { a: number; }')], [NO_PROP('foo', '{ a: number; } | { b: string; }')]), 0],
  'OTHER-PROPERTY': ['Another missing property of the same type is new', () => added([NO_PROP('bar')], [NO_PROP('foo')]), 1],
  'OTHER-TYPE': ['The same missing property of another whole type is new', () => added([NO_PROP('foo', '{ b: string; }')], [NO_PROP('foo')]), 1],
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = (name: string): string | null => { const [, run, want] = CASES[name]!, got = run(); return got === want ? null : `${got} new errors instead of ${want}`; };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `TYPES-SAME-ERROR-${name}`, title: CASES[name]![0],
  async run(ctx) { const red = redOf(name); ctx.recorder.event('types.compared', { ok: !red }); return red ? simWorldFailure(red) : { ok: true }; },
}));
