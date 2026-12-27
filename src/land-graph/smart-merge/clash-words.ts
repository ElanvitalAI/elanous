// Word-level checks for two rewrites, and scope-local duplicate detection.
const lex = (s: string): string[] => s.match(/[\p{L}\p{N}_$]+|===|!==|=>|&&|\|\||\?\?|\?\.|\.\.\.|>=|<=|==|!=|\+\+|--|[!><?+\-*/%=]/gu) ?? [];
const sensitive = /account|mask|redact|anonym|hash|secret|token|passw|credential|key|permission|allow|den(?:y|ied)|forbid|role|owner|price|cost|usd|krw|budget|limit|amount|balance|charge|refund|consent|delet|remov|^\d/iu;

/** LCS changes, bounded so a pathological line is sent to a reader. */
function changes(base: string[], side: string[]): { added: string[]; removed: string[] } | undefined {
  const cols = side.length + 1;
  if ((base.length + 1) * cols > 400_000) return undefined;
  const table = new Uint32Array((base.length + 1) * cols);
  for (let i = base.length - 1; i >= 0; i--) for (let j = side.length - 1; j >= 0; j--)
    table[i * cols + j] = base[i] === side[j] ? 1 + table[(i + 1) * cols + j + 1]! : Math.max(table[(i + 1) * cols + j]!, table[i * cols + j + 1]!);
  const added: string[] = [], removed: string[] = []; let i = 0, j = 0;
  while (i < base.length || j < side.length) {
    if (i < base.length && j < side.length && base[i] === side[j]) { i++; j++; }
    else if (j === side.length || (i < base.length && table[(i + 1) * cols + j]! >= table[i * cols + j + 1]!)) removed.push(base[i++]!);
    else added.push(side[j++]!);
  }
  return { added, removed };
}
const missing = (need: string[], have: string[]): string | undefined => {
  let at = 0;
  for (const word of need) { while (at < have.length && have[at] !== word) at++; if (at === have.length) return word; at++; }
  return undefined;
};

/** Undefined means the sensitive edits must retain the old strict rule. */
export function wordFaults(base: string, own: string, main: string, answer: string): string[] | undefined {
  const b = lex(base), o = changes(b, lex(own)), m = changes(b, lex(main));
  if (!o || !m) return ['needs a reader: word comparison is too large'];
  // An unchanged sensitive identifier is context, but changing one can change rights or secrets.
  if ([...o.added, ...o.removed, ...m.added, ...m.removed].some(w => sensitive.test(w))) return undefined;
  const signs = (s: string) => lex(s.replace(/(['"`])(?:\\.|(?!\1).)*?\1/gu, '').replace(/\?\s*:/gu, ':')).filter(w => /^(?:!|&&|\|\||>|>=|<|<=|===|!==|==|!=|\?|\?\?|\.\.\.|\+|-|\*|\/|%|=|=>|\+\+|--)$/u.test(w));
  if (JSON.stringify(signs(base)) !== JSON.stringify(signs(own)) || JSON.stringify(signs(base)) !== JSON.stringify(signs(main))) return undefined;
  const a = lex(answer), faults: string[] = [];
  for (const [side, delta] of [['main', m], ['branch', o]] as const) {
    const absent = missing(delta.added, a);
    if (absent) faults.push(`${side} added word missing or out of order: ${absent}`);
  }
  for (const word of m.removed) if (!m.added.includes(word) && a.filter(w => w === word).length > lex(main).filter(w => w === word).length + o.added.filter(w => w === word).length)
    faults.push(`main took out word returned: ${word}`);
  return faults;
}

/** Maximum occurrences in one brace scope. Strings and comments do not open scopes. */
export function scopeCount(text: string, line: string): number {
  const counts = new Map<number, number>(); let next = 0, stack = [0], blockComment = false;
  for (const raw of text.split('\n')) {
    if (raw.trim() === line) { const id = stack[stack.length - 1]!; counts.set(id, (counts.get(id) ?? 0) + 1); }
    let quote = '', escape = false;
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i]!, n = raw[i + 1];
      if (blockComment) { if (c === '*' && n === '/') { blockComment = false; i++; } continue; }
      if (quote) { if (escape) escape = false; else if (c === '\\') escape = true; else if (c === quote) quote = ''; continue; }
      if (c === '/' && n === '/') break;
      if (c === '/' && n === '*') { blockComment = true; i++; continue; }
      if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
      if (c === '{') stack.push(++next);
      else if (c === '}' && stack.length > 1) stack.pop();
    }
  }
  return Math.max(0, ...counts.values());
}
