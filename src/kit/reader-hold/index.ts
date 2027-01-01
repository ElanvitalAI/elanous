/** Facts must include complete patches; null means the list or a patch could not be read. */
export interface ChangedFile { path: string; patch: string; /** where a moved file was before: a product file moved into a test or document folder is taken away from the product */ from?: string }
export type ReaderDecision = { hold: boolean; reason: string; retry?: true };
// A path is «proof» or «words» only where it cannot ship: scenes of a named world, their packs and expectations, the test folders,
// test files beside their subject, the documents folder and review notes. Everything else is product, also `packs/`, skills, agent
// prompts, public documents and the simulator's own engine: a doubt is held.
const test = /^src\/ux-sim\/sim-world\/[^/]+\/.|^src\/ux-sim\/worlds\/(?:packs|expect)\/|^tests?\/|(?:^|\/)__tests__\/|\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const words = /^docs\/|^\.rules\/reviews\//u;
const sensitive = /money|payment|billing|refund|price|purchase|permission|authori[sz]|access|secret|token|credential|password|delet|customer.{0,30}(?:mail|email)|(?:mail|email).{0,30}customer/iu;
/** Decide from the actual change, never the card. Line numbers refer to the old file. */
export function readerDecision(files: readonly ChangedFile[] | null): ReaderDecision {
  if (!files || !files.length) return { hold: true, reason: 'changed files could not be read', retry: true };
  for (const f of files) {
    if (!f.path || typeof f.patch !== 'string') return { hold: true, reason: 'changed files could not be read', retry: true };
    if ((test.test(f.path) || words.test(f.path)) && sensitive.test(f.path + '\n' + f.patch)) {
      let line = 0, inHunk = false;
      for (const s of f.patch.split('\n')) {
        const h = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/u.exec(s);
        if (h) { line = Number(h[1]); inHunk = true; continue; }
        if (!inHunk) continue;
        if (s.startsWith('-')) {
          if (/\b(?:expect|assert)(?:\b|\s*\.)|\b(?:it|test|describe)\s*(?:\.|\()|\bdef\s+test_\w+/u.test(s) && test.test(f.path)) return { hold: true, reason: `${f.path}:${line}: removed check or case in a sensitive test` };
          if (sensitive.test(s)) return { hold: true, reason: `${f.path}:${line}: removed sensitive line` };
          line++;
        } else if (s.startsWith('+')) {
          if (/\b(?:it|test|describe)\s*\.\s*(?:skip|skipIf|todo)\b|\b(?:xit|xtest|xdescribe)\s*\(|@(?:pytest\.mark|unittest)\.skip\w*|#\s*\[ignore(?:\s*\]|\s*\()/u.test(s)) return { hold: true, reason: `${f.path}:${line}: skipped case in a sensitive test` };
        } else if (s.startsWith(' ')) line++;
      }
    }
  }
  const isProduct = (path: string): boolean => !test.test(path) && !words.test(path);
  const product = files.find(f => isProduct(f.path) || (f.from !== undefined && isProduct(f.from)));
  if (product && !isProduct(product.path)) return { hold: true, reason: `${product.from} → ${product.path}: a product file was moved away` };
  return product ? { hold: true, reason: `${product.path}: product change needs a reader` } : { hold: false, reason: 'only tests, scenes or documents changed' };
}

/** Read all pages and reject incomplete or truncated facts. */
export function readChangedFiles(pr: number, read: (args: string[]) => { ok: boolean; stdout: { toString(encoding: 'utf8'): string } }): ChangedFile[] | null {
  try {
    const endpoint = `repos/{owner}/{repo}/pulls/${pr}`;
    const meta = read(['api', endpoint]), result = read(['api', '--paginate', '--slurp', `${endpoint}/files?per_page=100`]);
    if (!meta.ok || !result.ok) return null;
    const m = JSON.parse(meta.stdout.toString('utf8')), pages = JSON.parse(result.stdout.toString('utf8'));
    if (!Number.isInteger(m.changed_files) || m.changed_files < 1 || !Array.isArray(pages) || pages.some((p: unknown) => !Array.isArray(p))) return null;
    const rows = pages.flat();
    if (rows.length !== m.changed_files || rows.some((r: any) => typeof r.filename !== 'string' || (r.previous_filename !== undefined && typeof r.previous_filename !== 'string') || (r.changes !== 0 && typeof r.patch !== 'string') || (r.patch !== undefined && typeof r.patch !== 'string') || (r.changes > 0 && !r.patch.includes('@@ '))) || new Set(rows.map((r: any) => r.filename)).size !== rows.length) return null;
    // GitHub omits or truncates large patches. Count both sides before trusting one.
    for (const r of rows) {
      if (!Number.isInteger(r.additions) || !Number.isInteger(r.deletions)) return null;
      const lines = ((r.patch ?? '') as string).split('\n');
      let inHunk = false;
      for (const line of lines) {
        if (line.startsWith('@@')) {
          if (!/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/u.test(line)) return null;
          inHunk = true;
        } else if ((line.startsWith('+') || line.startsWith('-') || line.startsWith(' ')) && !inHunk) return null;
      }
      const added = lines.filter((l: string) => l.startsWith('+')).length;
      const removed = lines.filter((l: string) => l.startsWith('-')).length;
      if (added !== r.additions || removed !== r.deletions) return null;
    }
    return rows.map((r: any) => ({ path: r.filename, patch: r.patch ?? '', ...(typeof r.previous_filename === 'string' && r.previous_filename !== r.filename ? { from: r.previous_filename } : {}) }));
  } catch { return null; }
}
