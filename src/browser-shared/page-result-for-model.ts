/** What the AI reads of a page result: the page once, inside its labelled record. The same text beside the record is for
 *  our own readers; sent along, it doubles every reading and pushes the middle of the page over the result limit.
 *  A page longer than one result may hold ends at a whole line, says which part this is, and how to read on. */
import { linesPart, partOf } from './page-part.js';

interface PageRecord { trust?: unknown; next?: unknown; data?: Record<string, unknown> }
/** One long text of a record: what it holds, how to put a shorter one in its place, and the words for the part that is left. */
interface LongText { read(): string; keep(bytes: number): void }

const bytes = (value: string) => Buffer.byteLength(value);
const parsed = (text: string): PageRecord | undefined => {
  try {
    const page = JSON.parse(text) as PageRecord;
    return page?.trust === 'untrusted' && page.data && typeof page.data === 'object' ? page : undefined;
  } catch { return undefined; }
};
/** The longest beginning within that many bytes, never half a letter. */
function beginning(text: string, limit: number): string {
  if (bytes(text) <= limit) return text;
  let low = 0, high = text.length;
  while (low < high) { const middle = (low + high + 1) >> 1; if (bytes(text.slice(0, middle)) <= limit) low = middle; else high = middle - 1; }
  return text.slice(0, /[\uD800-\uDBFF]/.test(text[low - 1] ?? '') ? low - 1 : low);
}

function longTexts(page: PageRecord, body: Record<string, unknown>): LongText[] {
  const data = page.data!, found: LongText[] = [];
  if (typeof data.snapshot === 'string' && typeof body.total === 'number' && typeof body.lines === 'number') {
    const from = typeof body.from === 'number' ? body.from : 1, total = body.total;
    let rows = data.snapshot.split('\n').slice(0, body.lines);
    found.push({ read: () => String(data.snapshot), keep: limit => {
      let size = 0, count = 0;
      while (count < rows.length && (count === 0 || size + bytes(rows[count]!) + 1 <= limit)) { size += bytes(rows[count]!) + 1; count++; }
      rows = rows.slice(0, count);
      data.snapshot = [...rows, linesPart(from, count, total)].join('\n'); data.truncated = from - 1 + count < total;
    } });
  }
  if (data.values && typeof data.values === 'object') {
    const values = data.values as Record<string, unknown>, from = typeof body.from === 'number' ? body.from : 0;
    const lengths = (body.lengths ?? {}) as Record<string, number>;
    for (const [name, value] of Object.entries(values)) if (typeof value === 'string' && typeof lengths[name] === 'number') {
      found.push({ read: () => String(values[name]), keep: limit => {
        const left = beginning(String(values[name]), limit);
        values[name] = left;
        page.next = partOf(Object.keys(values).filter(key => typeof values[key] === 'string' && from + String(values[key]).length < lengths[key]!)
          .map(key => ({ name: key, from, to: from + String(values[key]).length, total: lengths[key]! })));
      } });
    }
  }
  return found;
}

/** Shortens the longest text until the whole fits. A text is never cut to nothing: what cannot fit is left to the general limit. */
function fit(whole: () => unknown, texts: LongText[], limit: number | undefined): unknown {
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0) return whole();
  for (let round = 0; round < 2 * texts.length + 2; round++) {
    const over = bytes(JSON.stringify(whole())) - limit;
    if (over <= 0) break;
    const longest = [...texts].sort((a, b) => bytes(b.read()) - bytes(a.read()))[0];
    if (!longest) break;
    longest.keep(Math.max(1, bytes(longest.read()) - over - 200)); // not-policy: room for the words about the part
  }
  return whole();
}

export function pageResultForModel(result: unknown, limit?: number): unknown {
  if (!result || typeof result !== 'object') return result;
  const { output, ...body } = result as Record<string, unknown>;
  if (typeof output !== 'string') return result;
  if (body.trust === 'untrusted') {
    const page = parsed(output);
    if (!page) return result;
    const data = page.data!;
    const rest = Object.entries(body).filter(([key, value]) => key !== 'trust'
      && !(Object.hasOwn(data, key) && JSON.stringify(data[key]) === JSON.stringify(value)));
    return fit(() => ({ ...Object.fromEntries(rest), output: page }), longTexts(page, body), limit);
  }
  // A list of steps: each reading is one line of the output, and the raw text stands a second time under results.
  if (!Array.isArray(body.results)) return result;
  const results = body.results as Array<{ index?: unknown; result?: Record<string, unknown> }>;
  const texts: LongText[] = [], read = new Set<number>();
  const lines = output.split('\n').map(line => {
    const step = /^Step (\d+) \([a-z_]+\): (?=\{)/.exec(line);
    const at = Number(step?.[1]) - 1, page = step ? parsed(line.slice(step[0].length)) : undefined;
    if (!page) return () => line;
    read.add(at); texts.push(...longTexts(page, results[at]?.result ?? {}));
    return () => step![0] + JSON.stringify(page);
  });
  if (!read.size) return result;
  const kept = results.map((one, at) => read.has(at) && one.result ? { ...one, result: { ok: one.result.ok } } : one);
  return fit(() => ({ ...body, results: kept, output: lines.map(line => line()).join('\n') }), texts, limit);
}
