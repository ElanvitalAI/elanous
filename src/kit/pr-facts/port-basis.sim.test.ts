import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds } from '../gate-desk/index.js';
import { createPrFactsPort } from './port.js';

// SMART-RECEIPT-ONE scene (12-09 22:58 live: test-run lane = 140 pr-facts lines · cancelled 8,632 vs done 3,148): main moves 10 times
// and a rail installs a new build on every move · 30 merged PRs whose files main never touches + 3 whose files it does.
// Before: every move re-keyed every PR (build ⊕ main in the token) → 33 × 10 re-submits. After: the 30 keep their first job
// (0 re-submits · 0 cancels) · only the 3 overlapped PRs are measured on the new main.
const sha = (n: number) => n.toString(16).padStart(40, '0');
test('main moves 10× with a new build each time: 30 untouched PRs re-submit 0 · the 3 overlapped PRs re-submit on each move', () => {
  const root = mkdtempSync(join(tmpdir(), 'prf-basis-'));
  try {
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const overlapped = new Set([31, 32, 33]);
    const head = (pr: number) => sha(0x10000 + pr);
    let main = sha(1); let build = sha(0x900);
    const asked: string[] = [];
    const port = createPrFactsPort({
      home: join(root, 'home'), inputs: () => ({ policyHash: 'f'.repeat(64), build, main }),
      desk: () => ({ store, kinds }), by: 'JUDGE-BUTLER', prefetchMax: 999, log: () => {},
      overlap: (pr, _h, from, to) => { asked.push(`${pr}:${from.slice(-2)}..${to.slice(-2)}`); return overlapped.has(pr); },
    });
    const sweep = () => { for (let pr = 1; pr <= 33; pr++) port(pr, head(pr), null, false); };
    sweep();
    for (let move = 2; move <= 11; move++) { main = sha(move); build = sha(0x900 + move); sweep(); }
    const jobs = (pr: number) => store.list().filter(j => j.kind === 'pr-facts' && j.params.pr === String(pr));
    for (let pr = 1; pr <= 30; pr++) {
      expect(jobs(pr)).toHaveLength(1);                         // 0 re-submits
      expect(jobs(pr)[0]!.status).toBe('queued');               // 0 cancels
      expect(jobs(pr)[0]!.params.main).toBe(sha(1));            // measured on the first main · facts stand
    }
    for (const pr of overlapped) {
      expect(jobs(pr)).toHaveLength(11);                        // one per move
      expect(jobs(pr).filter(j => j.status === 'queued').map(j => j.params.main)).toEqual([sha(11)]);
    }
    const cancelled = store.list().filter(j => j.status === 'cancelled').length;
    expect(cancelled).toBe(30);                                 // 3 PRs × 10 moves (was 33 × 10 = 330)
    expect(asked.length).toBeGreaterThan(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('no overlap port / unreadable overlap = measure on the current main (fail closed · the old behaviour)', () => {
  const root = mkdtempSync(join(tmpdir(), 'prf-basis-'));
  try {
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    let main = sha(1);
    const mk = (overlap?: () => boolean | null) => createPrFactsPort({ home: join(root, 'home'), inputs: () => ({ policyHash: 'f'.repeat(64), build: sha(0x900), main }),
      desk: () => ({ store, kinds }), by: 'JUDGE-BUTLER', prefetchMax: 999, log: () => {}, ...(overlap ? { overlap } : {}) });
    mk()(1, sha(0x10001), null, false);
    mk(() => null)(2, sha(0x10002), null, false);
    main = sha(2);
    mk()(1, sha(0x10001), null, false);
    mk(() => null)(2, sha(0x10002), null, false);
    for (const pr of ['1', '2']) {
      const q = store.list().filter(j => j.params.pr === pr && j.status === 'queued');
      expect(q.map(j => j.params.main)).toEqual([sha(2)]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
