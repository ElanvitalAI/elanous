// CHAT-LIVE-WIDGET — a ```live block of an answer: values the person moves, and numbers that follow at once. The AI writes names and
// arithmetic, never code: a formula is read by the small reader below (no eval, no Function), so nothing in an answer can run.

export interface LiveInput {
  readonly id: string; readonly label: string; readonly unit: string; readonly kind: 'slide' | 'pick' | 'switch';
  readonly value: number; readonly min: number; readonly max: number; readonly step: number; readonly marks: readonly number[];
  readonly options: readonly { readonly label: string; readonly value: number }[];
}
type Sum = (values: Readonly<Record<string, number>>) => number;
export interface LiveResult { readonly label: string; readonly unit: string; readonly digits: number; readonly sign: boolean; readonly main: boolean; readonly note: string; readonly of: Sum }
export interface LiveBar { readonly label: string; readonly highlight: boolean; readonly of: Sum }
export interface LiveBlock {
  readonly title: string; readonly note: string; readonly inputs: readonly LiveInput[]; readonly results: readonly LiveResult[];
  readonly bars: readonly LiveBar[]; readonly barsUnit: string; readonly barsDigits: number;
}

const MOST_INPUTS = 6, MOST_RESULTS = 8, MOST_BARS = 24, MOST_STEPS = 24, LONGEST_FORMULA = 600;
const NAME = /^[\p{L}_][\p{L}\p{N}_]{0,30}$/u;
const FUNCTIONS: Readonly<Record<string, { readonly takes: readonly [number, number]; readonly run: (...n: number[]) => number }>> = {
  min: { takes: [1, 9], run: Math.min }, max: { takes: [1, 9], run: Math.max }, abs: { takes: [1, 1], run: Math.abs },
  round: { takes: [1, 2], run: (n = 0, d = 0) => Math.round(n * 10 ** d) / 10 ** d }, floor: { takes: [1, 1], run: Math.floor }, ceil: { takes: [1, 1], run: Math.ceil },
  sqrt: { takes: [1, 1], run: Math.sqrt }, pow: { takes: [2, 2], run: Math.pow }, log: { takes: [1, 1], run: Math.log }, ln: { takes: [1, 1], run: Math.log }, exp: { takes: [1, 1], run: Math.exp },
  if: { takes: [3, 3], run: (test = 0, yes = 0, no = 0) => (test ? yes : no) },
};
const own = (table: object, name: string): boolean => Object.prototype.hasOwnProperty.call(table, name);

/** The ways a smaller AI writes the same arithmetic: ×, ÷, Math.pow, **, ===. */
const plainSigns = (text: string): string => text.replace(/\bMath\./g, '').replace(/[×·]/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-').replace(/\*\*/g, '^').replace(/([=!])==/g, '$1=');

/** Reads arithmetic: + - * / % ^, comparisons, brackets, the names of the inputs and the functions above. null: it is something else. */
export function readFormula(text: unknown, names: readonly string[], rejectZeroDivision = false): Sum | null {
  if (typeof text === 'number') return Number.isFinite(text) ? () => text : null;
  if (typeof text !== 'string' || !text.trim() || text.length > LONGEST_FORMULA) return null;
  const parts = plainSigns(text).match(/\d+(?:\.\d+)?(?:e[+-]?\d+)?|[\p{L}_][\p{L}\p{N}_]*|<=|>=|==|!=|&&|\|\||[-+*/%^(),<>?:]|\S/giu) ?? [];
  let at = 0;
  const wrong = (): never => { throw new Error('not a formula'); };
  const take = (one: string): boolean => (parts[at] === one ? (at += 1, true) : false);
  const row = (next: () => Sum, signs: Readonly<Record<string, (a: number, b: number) => number>>): Sum => {
    let left = next();
    while (at < parts.length && own(signs, parts[at]!)) { const run = signs[parts[at]!]!; at += 1; const a = left, b = next(); left = (v) => run(a(v), b(v)); }
    return left;
  };
  const choose = (): Sum => { const test = both(); if (!take('?')) return test; const yes = choose(); if (!take(':')) return wrong(); const no = choose(); return (v) => (test(v) ? yes(v) : no(v)); };
  const both = (): Sum => row(compare, { '&&': (a, b) => +(!!a && !!b), '||': (a, b) => +(!!a || !!b) });
  const compare = (): Sum => row(add, { '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '<=': (a, b) => +(a <= b), '>=': (a, b) => +(a >= b), '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b) });
  const add = (): Sum => row(times, { '+': (a, b) => a + b, '-': (a, b) => a - b });
  const times = (): Sum => row(minus, { '*': (a, b) => a * b, '/': (a, b) => rejectZeroDivision && b === 0 ? Number.NaN : a / b, '%': (a, b) => a % b });
  const minus = (): Sum => { if (take('-')) { const of = minus(); return (v) => -of(v); } if (take('+')) return minus(); return power(); };
  const power = (): Sum => { const base = one(); if (!take('^')) return base; const by = minus(); return (v) => base(v) ** by(v); };
  const one = (): Sum => {
    const part = parts[at] ?? wrong(); at += 1;
    if (part === '(') { const inside = choose(); return take(')') ? inside : wrong(); }
    if (/^\d/.test(part)) { const n = Number(part); return () => n; }
    if (names.includes(part)) return (v) => v[part] ?? Number.NaN;
    if (!own(FUNCTIONS, part) || !take('(')) return wrong();
    const known = FUNCTIONS[part]!, given: Sum[] = [choose()];
    while (take(',')) given.push(choose());
    if (!take(')') || given.length < known.takes[0] || given.length > known.takes[1]) return wrong();
    return (v) => known.run(...given.map((of) => of(v)));
  };
  try { const sum = choose(); return at === parts.length ? sum : null; } catch { return null; }
}

const word = (value: unknown, most = 120): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, most) : '');
const number = (value: unknown): number | null => {
  const n = typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const rows = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => !!one && typeof one === 'object' && !Array.isArray(one)) : []);
const digitsOf = (value: unknown, else_: number): number => { const n = number(value); return n === null ? else_ : Math.min(6, Math.max(0, Math.round(n))); };

function inputOf(row: Record<string, unknown>): LiveInput | null {
  const id = word(row.id), label = word(row.label), unit = word(row.unit, 20);
  if (!NAME.test(id) || own(FUNCTIONS, id) || !label) return null;
  const plain = { id, label, unit, min: 0, max: 1, step: 1, marks: [], options: [] };
  if (typeof row.value === 'boolean') return { ...plain, kind: 'switch', value: +row.value };
  const options = rows(row.options).flatMap((one) => { const value = number(one.value), name = word(one.label, 40); return value === null || !name ? [] : [{ label: name, value }]; }).slice(0, 8);
  const value = number(row.value);
  if (options.length > 1) return { ...plain, kind: 'pick', options, value: options.some((one) => one.value === value) ? value! : options[0]!.value };
  const min = number(row.min), max = number(row.max);
  if (min === null || max === null || min >= max) return null;
  const asked = number(row.step), step = asked !== null && asked > 0 && asked <= max - min ? asked : (max - min) / 100;
  const marks = (Array.isArray(row.marks) ? row.marks : [min, max]).flatMap((one) => { const mark = number(one); return mark !== null && mark >= min && mark <= max ? [mark] : []; }).slice(0, 6);
  return { ...plain, kind: 'slide', min, max, step, marks, value: Math.min(max, Math.max(min, value ?? min)) };
}

/** JSON as a smaller AI writes it: a comma too many, a comment on its own line, curly quotes around the names. */
function looseJson(text: string): unknown {
  for (const one of [text, text.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'), text.replace(/[“”]/g, '"').replace(/,(\s*[}\]])/g, '$1')]) try { return JSON.parse(one); } catch { /* The next reading. */ }
  return null;
}

/** The block, or null when it is not one. A formula that can't be read shows as a dash beside the ones that can; with none that can, null. */
export function liveOf(text: string): LiveBlock | null {
  const raw = looseJson(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const all = raw as Record<string, unknown>, given = rows(all.inputs), wanted = rows(all.results), lines = rows(all.bars);
  if (given.length > MOST_INPUTS || wanted.length > MOST_RESULTS || lines.length > MOST_BARS || (!wanted.length && !lines.length)) return null;
  const inputs = given.map(inputOf);
  if (inputs.some((one) => !one) || new Set(inputs.map((one) => one!.id)).size !== inputs.length) return null;
  const names = inputs.map((one) => one!.id);
  // `steps`: sums with a name, each built on the ones before it, so that no formula has to say the same thing twice.
  const steps: { readonly id: string; readonly of: Sum }[] = [];
  const walk = (values: Readonly<Record<string, number>>): Readonly<Record<string, number>> => { const all = { ...values }; for (const step of steps) all[step.id] = step.of(all); return all; };
  let read = 0;
  const sumOf = (value: unknown): Sum => {
    const sum = readFormula(value, names);
    if (!sum) return () => Number.NaN; // a dash: the numbers that could be read stay
    read += 1;
    return steps.length ? (values) => sum(walk(values)) : sum;
  };
  const between = rows(all.steps);
  if (between.length > MOST_STEPS) return null;
  for (const row of between) {
    const id = word(row.id), sum = readFormula(row.formula ?? row.value, names);
    if (!NAME.test(id) || own(FUNCTIONS, id) || names.includes(id)) return null;
    names.push(id); steps.push({ id, of: sum ?? (() => Number.NaN) });
  }
  const results = wanted.map((row): LiveResult | null => {
    const of = sumOf(row.formula ?? row.value), label = word(row.label);
    return label ? { label, of, unit: word(row.unit, 20), digits: digitsOf(row.digits, 2), sign: row.sign === true, main: row.main === true, note: word(row.note) } : null;
  });
  const bars = lines.map((row): LiveBar | null => {
    const of = sumOf(row.formula ?? row.value), label = word(row.label, 60);
    return label ? { label, of, highlight: row.highlight === true } : null;
  });
  if (!read || results.some((one) => !one) || bars.some((one) => !one)) return null;
  return { title: word(all.title), note: word(all.note, 300), inputs: inputs as LiveInput[], results: results as LiveResult[], bars: bars as LiveBar[], barsUnit: word(all.barsUnit, 20), barsDigits: digitsOf(all.barsDigits, 2) };
}

/** «29.90조 원», «+2.99조». A sum that has no answer (divided by zero) is a dash, never «NaN». */
export function liveNumber(value: number, unit: string, digits: number, sign = false): string {
  if (!Number.isFinite(value)) return '—';
  const size = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const zero = !/[1-9]/.test(size);
  const joined = !unit ? '' : /^[a-z]/i.test(unit) ? ` ${unit}` : unit;
  const before = /^[$€£¥₩]$/.test(unit) ? unit : '';
  return `${zero ? '' : value < 0 ? '−' : sign ? '+' : ''}${before}${size}${before ? '' : joined}`;
}

/** How many decimals a value of this step needs. */
export const stepDigits = (step: number): number => { const text = String(Number(step.toPrecision(6))); return text.includes('e') ? 6 : Math.min(6, text.split('.')[1]?.length ?? 0); };

/** ```next — up to four short lines the person can press to say next. */
export function nextLines(text: string): string[] {
  return text.split('\n').map((line) => word(line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ''), 100)).filter(Boolean).slice(0, 4);
}
