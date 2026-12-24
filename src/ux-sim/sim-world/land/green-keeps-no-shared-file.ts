// GREEN-KEEPS-WHEN-NO-FILE-IS-SHARED. S: a PR is GREEN and main took other PRs since. C (12-24): ten of 21 GREENs measured again in an hour shared no file with
// main, only a third file that imports from both, and each waited over an hour for a server. Q: is that GREEN measured again? A: not within 24 hours. The car
// is still checked on today's main before it lands. It is measured again when a file is shared, or when a gate, security, deletion, money or customer file
// stands behind that import. More than two new reds among the last twenty such landings put the old rule back.
// Observation: `train.receipt-kept`. Decision: the files that import both. Recovery: the value goes to 0 and DIRECTOR is told.
// Real: git, the overlap reader, the receipt choice of the train, the pass after landing, the value ledger. Given: a small repository, the GREEN, the reds.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { KEEP_KEY } from '../../../kit/receipt-carry/index.js';
import { landedRedPass } from '../../../land-graph/train/landed-red-live.js';
import { trainReceipt, type LivePaths } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './receipt-carry-reads.js';

const HOUR = 3_600_000, both = (a: string, b: string) => `import { part } from '${a}'; import { other } from '${b}'; export const both = [part, other];\n`;
const set = (root: string, value: number) => setOpsValue({ key: KEEP_KEY, value, by: 'OP', why: 'scene' }, { stateRoot: root, now: new Date() });

async function asks(root: string) {
  const w = world(root), VAULT = 'src/kit/vault/x.ts', GATE = 'src/land-graph/both.ts';
  const base = w.commit({ 'src/both.ts': both('./part.js', './other.js'), [VAULT]: 'export const other = 1;\n', 'src/lone.ts': 'export const part = 1;\n', 'src/behind.ts': both('./lone.js', './kit/vault/x.js'),
    'src/deep.ts': 'export const part = 1;\n', [GATE]: both('../deep.js', '../other.js') }, w.base);
  const pr = (file: string) => w.commit({ [file]: "export const part = 'pr';\n" }, base), plain = pr('src/part.ts'), lone = pr('src/lone.ts'), deep = pr('src/deep.ts');
  const main = (file: string) => w.commit({ [file]: 'export const other = 2;\nexport const part = 2;\n' }, base), other = main('src/other.ts');
  const ask = (head: string, to: string, ageH = 1) => {
    w.git('update-ref', 'refs/remotes/origin/main', to);
    const dir = join(root, 'green'), receipt = { dir, head, base, mtimeMs: Date.now() - ageH * HOUR };
    return trainReceipt({ stateRoot: root, receipt: () => receipt }, 1, head, { stateRoot: root, repo: w.repo, seatState: root } as unknown as LivePaths)?.dir === dir ? 'keeps' : 'measured again';
  };
  const got: Record<string, string> = { importedByAThird: ask(plain, other), sameFile: ask(plain, main('src/part.ts')), secretBehind: ask(lone, main(VAULT)), gateImports: ask(deep, other), dayOld: ask(plain, other, 25) };
  await set(root, 0); got.off = ask(plain, other);
  return got;
}

/** So many landings on a kept GREEN were red right after it. */
async function reds(root: string, count: number, /** of the first: seen again by a second server or not, and the message door is shut once */ unsteady = false, shut = false) {
  const w = world(root), now = Date.now(), land = join(root, 'land-graph'), ledgerFile = join(land, 'train.jsonl'), told: string[] = [], rows: string[] = [], seen: Record<string, string> = {};
  await set(root, 24);
  for (let pr = 1; pr <= 5; pr++) {
    w.git('commit', '-q', '--allow-empty', '-m', `x (#${pr})`); const sha = w.git('rev-parse', 'HEAD'), at = new Date(now - 5 * HOUR + pr).toISOString();
    if (pr < 5) rows.push(JSON.stringify({ at, event: 'train.receipt-kept', pr, head: sha })); // the fifth, red as well, had no kept GREEN
    rows.push(JSON.stringify({ at, event: 'individual.landed', pr, head: sha, mergeSha: sha })); seen[sha] = pr <= count || pr === 5 ? 'red' : 'green';
  }
  w.git('update-ref', 'refs/remotes/origin/main', 'HEAD'); mkdirSync(land, { recursive: true });
  writeFileSync(ledgerFile, rows.join('\n') + '\n'); writeFileSync(join(land, 'landed-checks.json'), JSON.stringify(seen));
  if (unsteady) writeFileSync(join(land, 'landed-red.json'), JSON.stringify({ cases: { 1: { pr: 1, at: now, closed: true, tests: { 'src/a.test.ts > x': { hosts: ['one'], tries: 0, ended: true } } } } }));
  const pass = (min: number) => landedRedPass({ stateRoot: root, repo: w.repo, ledgerFile }, now + min * 60_000, { tell: line => { if (shut) { shut = false; throw Error('the door is shut'); } if (line.includes('receipt_keep_h')) told.push(line); } });
  await pass(0); const after = opsNumber(KEEP_KEY, root);
  await set(root, 24); await pass(2); // a person opens it again: the old reds do not close it
  return [after, told.length, opsNumber(KEEP_KEY, root)];
}

const WANT = { asks: { importedByAThird: 'keeps', sameFile: 'measured again', secretBehind: 'measured again', gateImports: 'measured again', dayOld: 'measured again', off: 'measured again' }, two: [24, 0, 24], three: [0, 1, 24], unsteady: [24, 0, 24], shut: [0, 1, 24] };
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-KEEPS-WHEN-NO-FILE-IS-SHARED', title: 'A GREEN keeps when main and the PR share only a third file that imports both', async run(ctx) {
  const at = (name: string) => { const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true }); return dir; };
  const got = { asks: await asks(at('asks')), two: await reds(at('two'), 2), three: await reds(at('three'), 3), unsteady: await reds(at('unsteady'), 3, true), shut: await reds(at('shut'), 3, false, true) };
  ctx.recorder.event('land.green-keeps', got);
  return JSON.stringify(got) === JSON.stringify(WANT) ? { ok: true } : { ok: false, reason: 'the GREEN is kept or measured as not said', diff: JSON.stringify({ got, want: WANT }) };
} }];
