import { expect, test } from 'bun:test';
import { sceneCheckLines } from './scene-check-line.js';

/** Is this line a measurement of the scene? `line` stands in the scene as written. */
const measures = (body: string, line: string, top = ''): boolean => {
  const source = `import { run } from '../../../product.js';\n${top}\nexport const scene = async (ctx: any) => {\n  const result = await run();\n${body}\n};\n`;
  expect(source).toContain(line);
  return sceneCheckLines(source, 'src/ux-sim/sim-world/x/one.ts', 'head', 1, () => null, { verdicts: true }).has(line);
};
const FAILS = "const fails: string[] = [];\nconst check = (name: string, pass: unknown) => { if (!pass) fails.push(name); };";
const END = "\n  return fails.length ? { ok: false } : { ok: true };";

test.each([
  ['a bare true', "check('always right', true);"],
  ['a log line', "ctx.recorder.event('scene.done', { rows: result.rows.length });"],
  ['a value compared with itself', "check('same with itself', result.rows === result.rows);"],
  ['a count without the promised one', "check('rows were read', result.rows.length);"],
])('%s says nothing about the product', (_name, line) => { expect(measures('  ' + line + END, line, FAILS)).toBe(false); });

test('a line that stands in no file of the scene is never given', () => {
  const lines = sceneCheckLines(`${FAILS}\nexport const scene = async () => {\n  check('three rows', (await run()).rows === 3);${END}\n};`, 'src/ux-sim/sim-world/x/one.ts', 'head', 1, () => null, { verdicts: true });
  expect(lines.has("check('three rows', (await run()).rows === 3);")).toBe(true);
  expect(lines.has("if (rows !== 3) throw new Error('product');")).toBe(false);
});

test('a promised value next to a count, or named in words, still measures', () => {
  expect(measures("  check('three rows', result.rows.length === 3);" + END, "check('three rows', result.rows.length === 3);", FAILS)).toBe(true);
  expect(measures("  check(`answer ${result.id}`, 'refused');" + END, "check(`answer ${result.id}`, 'refused');", FAILS)).toBe(true);
});

const LIST = 'const checks: Array<[string, boolean]> = [];';
const JUDGED = "\n  const failed = checks.filter(([, pass]) => !pass);\n  return failed.length ? { ok: false } : { ok: true };";
const TABLE = "  const table = [\n    { name: 'three rows', actual: result.rows.length, expected: 3 },\n  ];\n";
const ROW = "{ name: 'three rows', actual: result.rows.length, expected: 3 },";
const PUSH = "checks.push(['three rows', result.rows.length === 3]);";

test('LINKED-LINES: five ways a real scene writes a check that its answer looks at', () => {
  // SPOT-NO-PAID-KEY: a table of actual and expected
  expect(measures(TABLE + '  for (const c of table) {\n    const ok = JSON.stringify(c.actual) === JSON.stringify(c.expected);\n    if (!ok) return { ok: false };\n  }\n  return { ok: true };', ROW)).toBe(true);
  // The check is handed to the scene as a parameter
  const given = "is('dropped', result.drops.length, 1);";
  const lines = sceneCheckLines(`import { run } from '../../../product.js';
type Check = (what: string, got: unknown, want?: unknown) => void;
const scene = (id: string, body: (is: Check) => Promise<void>) => ({ id, async run() {
  const bad: string[] = [];
  await body((what, got, want = true) => { if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(what); });
  return bad.length ? { ok: false } : { ok: true };
} });
export const one = scene('ONE', async is => {
  const result = await run();
  ${given}
});`, 'src/ux-sim/sim-world/x/one.ts', 'head', 1, () => null, { verdicts: true });
  expect(lines.has(given)).toBe(true);
  // RTCU-NATIVE-MAC-HELPER-SIGN: a helper that writes [name, pass] down
  expect(measures("  const check = (name: string, pass: boolean) => { checks.push([name, pass]); };\n  check('unverified', result.identity === 'unverified');" + JUDGED, "check('unverified', result.identity === 'unverified');", LIST)).toBe(true);
  // BROWSER-SMS-OTP-LADDER: a comparison put in a list of answers
  expect(measures("  const checks: boolean[] = [];\n  checks.push(!result.text.includes('482913') && !result.text.includes('739104'));\n  return checks.every(Boolean) ? { ok: true } : { ok: false };", "checks.push(!result.text.includes('482913') && !result.text.includes('739104'));")).toBe(true);
  // MASKED-EDIT-KEEPS-THE-PAID-PICTURE: a comparison kept in a name; two blocks each have their own `ok`
  expect(measures("  const checks: Array<{ label: string; ok: boolean }> = [];\n  const record = (label: string, ok: boolean) => { checks.push({ label, ok }); };\n  {\n    const ok = result.status === 400 && result.calls === 0;\n    record('no request', ok);\n  }\n  {\n    const ok = result.status === 200;\n    record('one request', ok);\n  }\n  const failed = checks.filter(c => !c.ok);\n  if (failed.length > 0) return { ok: false };\n  return { ok: true };", 'const ok = result.status === 400 && result.calls === 0;')).toBe(true);
});

test.each([
  ['a list the answer never looks at', '  ' + PUSH + '\n  return { ok: true };', PUSH],
  ['a list of which only the length is asked', '  ' + PUSH + '\n  return checks.length ? { ok: true } : { ok: false };', PUSH],
  ['a list of which only the names are read', '  ' + PUSH + '\n  const failed = checks.filter(([name]) => !name);\n  return failed.length ? { ok: false } : { ok: true };', PUSH],
  ['a list handed to someone else', '  ' + PUSH + '\n  result.tidy(checks);' + JUDGED, PUSH],
  ['a list emptied again', '  ' + PUSH + '\n  checks.splice(0);' + JUDGED, PUSH],
  ['a list cut to nothing', '  ' + PUSH + '\n  checks.length = 0;' + JUDGED, PUSH],
  ['a name set again', '  let good = result.rows.length === 3;\n  good = true;\n  return good ? { ok: true } : { ok: false };', 'let good = result.rows.length === 3;'],
  ['a table of which only the length is asked', TABLE + '  return table.length === 1 ? { ok: true } : { ok: false };', ROW],
  ['a table that compares a thing with itself', "  const table = [\n    { name: 'three rows', actual: result.rows, expected: result.rows },\n  ];\n  for (const c of table) if (c.actual !== c.expected) return { ok: false };\n  return { ok: true };", "{ name: 'three rows', actual: result.rows, expected: result.rows },"],
])('%s is no link to the answer', (_name, body, line) => { expect(measures(body, line, LIST)).toBe(false); });

const rowsOf = (item: string, answer: string): string => `  const rows: any[] = [];\n  ${item}\n  rows.push({ ok: result.calls === 0 });\n  ${answer}`;
const ITEM = 'rows.push({ ok: result.rows.length === 3 });';
const OK = (test: string): string => `return ${test} ? { ok: true } : { ok: false };`;
test.each([
  ['a side that is always true', ITEM, OK('rows.every(r => r.ok || true)')],
  ['a side the scene fills in itself', 'rows.push({ ok: result.rows.length === 3, skipped: true });', OK('rows.every(r => r.ok || r.skipped)')],
  ['the same, asked for failures', 'rows.push({ ok: result.rows.length === 3, skipped: true });', OK('!rows.some(r => !r.ok && !r.skipped)')],
  ['a length no list can miss', ITEM, OK('rows.filter(r => !r.ok).length >= 0')],
  ['a length no list can miss, by a name', ITEM, 'const failed = rows.filter(r => !r.ok);\n  ' + OK('failed.length > -1')],
  ['one good row is enough', ITEM, OK('rows.some(r => r.ok)')],
  ['one good row is enough, not all of them', ITEM, OK('!rows.every(r => !r.ok)')],
  ['one good row is enough, by its number', ITEM, OK('rows.filter(r => r.ok).length > 0')],
  ['one good row is enough, by a search', ITEM, OK('rows.find(r => r.ok)')],
])('ONLY-WHAT-CAN-FAIL: %s', (_name, item, answer) => { expect(measures(rowsOf(item, answer), item)).toBe(false); });

test.each([
  ['every row', ITEM, OK('rows.every(r => r.ok)')],
  ['no failed row', ITEM, OK('!rows.some(r => !r.ok)')],
  ['no failed row in the list of failures', ITEM, 'const failed = rows.filter(r => !r.ok);\n  return failed.length ? { ok: false } : { ok: true };'],
  ['a length of zero', ITEM, OK('rows.filter(r => !r.ok).length === 0')],
  ['as many good rows as rows', ITEM, OK('rows.filter(r => r.ok).length === rows.length')],
  ['as many good values as values', 'rows.push({ ok: result.rows.length === 3 });', "const checks = { all: rows.every(r => r.ok) };\n  const good = Object.values(checks).filter(Boolean).length;\n  if (good !== Object.keys(checks).length) return { ok: false as const };\n  return { ok: true as const };"],
  ['a failed row ends the scene', ITEM, 'const bad = rows.find(r => !r.ok);\n  if (bad) throw new Error("row");\n  return { ok: true };'],
  ['both parts must hold', 'rows.push({ ok: result.rows.length === 3, kept: true });', OK('rows.every(r => r.ok && r.kept)')],
  ['either side is a check of its own', 'rows.push({ ok: result.rows.length === 3, other: result.calls === 1 });', OK('rows.every(r => r.ok || r.other)')],
])('ONLY-WHAT-CAN-FAIL still counts: %s', (_name, item, answer) => { expect(measures(rowsOf(item, answer), item)).toBe(true); });
