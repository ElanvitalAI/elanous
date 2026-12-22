import { DESKTOP_BROWSER_TOOL_NAMES } from '../tool-runtime/desktop-browser-catalog.js';

type Args = Record<string, unknown>;
type Reply = Record<string, unknown>;
export interface ParityCase { verb: string; args: Args }
export interface ParityRow { verb: string; ok: boolean; code: string }

// Only explicit cases execute: credentials, URLs and instance IDs belong to host facts,
// never to a built-in smoke test. Preserve case order for open → interaction → handoff.
export async function browserParitySweep(
  host: string, cases: unknown,
  execute: (verb: string, args: Args) => Promise<Reply>,
) {
  const required = DESKTOP_BROWSER_TOOL_NAMES.map(name => name.slice('desktop_browser_'.length));
  if (!host.trim() || !Array.isArray(cases)) throw new Error('Provide a host and an array of browser cases.');
  const seen = new Set<string>();
  for (const item of cases) {
    if (!item || typeof item.verb !== 'string' || !required.includes(item.verb) || seen.has(item.verb) ||
      !item.args || typeof item.args !== 'object' || Array.isArray(item.args))
      throw new Error('Each browser case needs a unique known verb and an args object.');
    seen.add(item.verb);
  }
  const rows: ParityRow[] = [];
  for (const item of cases as ParityCase[]) {
    try {
      const reply = await execute(item.verb, item.args);
      rows.push({ verb: item.verb, ok: reply.ok === true,
        code: reply.ok === true ? 'ok' : 'execution-failed' });
    } catch {
      // Raw replies/errors can contain credentials or page content. Keep the report safe.
      rows.push({ verb: item.verb, ok: false, code: 'browser-unavailable' });
    }
  }
  for (const verb of required) {
    if (!seen.has(verb)) rows.push({ verb, ok: false, code: 'missing-case' });
  }
  const failures = rows.filter(row => !row.ok).map(row => ({
    cell: `BROWSER-PARITY-${row.verb.toUpperCase().replaceAll('_', '-')}`,
    host, verb: row.verb, reason: row.code,
    next: row.code === 'missing-case' ? 'Supply a case and rerun.' : 'Inspect this verb on the target host and rerun.',
  }));
  return { schema: 'browser-parity@1', host, ok: failures.length === 0, rows, failures };
}
