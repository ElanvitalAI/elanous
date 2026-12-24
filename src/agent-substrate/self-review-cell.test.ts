import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gitAt, SMART_MERGE_IDENTITY } from '../git-fs/smart-run.js';
import { judgeCellInput, listChecklist } from '../release-loop/checklist.js';
import { add } from '../release-loop/feature-store.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { harness } from './self-review-cli-test-fixture.js';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { measureCellReviewInput } from '../kit/requirement-judge/contract-review.js';

const cleanups: Array<() => void> = [];
const savedState = process.env.ELANOUS_STATE_DIR;
const savedSource = process.env.ELANOUS_STATE_DIR_SOURCE;
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  if (savedState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedState;
  if (savedSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = savedSource;
});
const clear = 'VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none\nROW C1: kept code.ts:1';
function fixture(title = 'ordinary cell', code = 'export function ordinary() { return true; }\n') {
  const root = mkdtempSync(join(tmpdir(), 'review-cell-test-'));
  const previous = { config: getElanousConfigDirOverride(), configSource: getElanousConfigDirOverrideSource() };
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; setElanousConfigDir(root);
  cleanups.push(() => {
    if (previous.config) setElanousConfigDir(previous.config, previous.configSource); else resetElanousConfigDir(); rmSync(root, {recursive:true,force:true}); });
  const repo = join(root, 'repo'); mkdirSync(repo); const runner = gitAt(repo);
  const git = (...args: string[]) => { const r = runner([...SMART_MERGE_IDENTITY,...args]); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
  git('init','-qb','main'); writeFileSync(join(repo,'code.ts'), code); git('add','.'); git('commit','-qm','first (#101)');
  const main = git('rev-parse','HEAD'); git('update-ref','refs/remotes/origin/main',main);
  add('0.4.27', {id:'CELL',title,status:'yellow',evidence:'#101',doneCriterion:'C1: ordinary calls return true',updatedAt:'2026-12-24T00:00:00Z',updatedBy:'test'},'0.4.26','0.4.27');
  const dir = join(root,'review-results'); mkdirSync(dir);
  writeFileSync(join(dir,`prior-101-${main.slice(0,12)}.json`),JSON.stringify({pr:101,headCommit:main,reviewed:true,verdict:'fail',findings:[{id:'old',class:'core',text:'old call fails'}],mustFix:['old call fails']}));
  const h = harness(); h.deps.reviewRepositoryPath = repo;
  const prompts: string[] = []; h.deps.makeApiLlm = () => async prompt => { prompts.push(prompt); return clear+'\nOLD 1: gone code.ts:1'; };
  const opts = {cell:'CELL',model:'gpt-6-sol',save:'cell',json:true,reviewDenyBackends:[] as string[]};
  return {root,repo,main,dir,h,prompts,opts,git};
}

test('cell command renders the shared prompt, full pinned source, old findings and all three core definitions in one call', async () => {
  const f = fixture(); const out = await runSelfReviewCliCommand([],f.opts,f.h.deps);
  expect(out.failed).toBe(0); expect(f.prompts).toHaveLength(1);
  const prompt = f.prompts[0]!;
  for (const text of ['Mock-first evidence policy','ordinary','C1: ordinary calls return true','OLD 1','old call fails',f.main,
    'something that ordinarily worked is broken','a road in the code to secrets, permissions, deletion, money or customer data',
    'a completion row that the code does not keep, so that green would be false','ordinary situation in which it always happens','rare combination']) expect(prompt).toContain(text);
});

test('measurement refuses a commit outside main and an unknown cell before any model call', async () => {
  const f = fixture();
  expect(() => measureCellReviewInput('OTHER',undefined,f.repo,f.root)).toThrow('expected one board row');
  writeFileSync(join(f.repo,'branch.ts'),'export const branch = 1;'); f.git('add','.'); f.git('commit','-qm','unlanded');
  const out = await runSelfReviewCliCommand([],{...f.opts,commit:f.git('rev-parse','HEAD')},f.h.deps);
  expect(out.failed).toBe(1); expect(f.prompts).toEqual([]); expect(f.h.errs.join()).toContain('not on main');
});


test('valid old answers save exactly one pinned record; omitted, repeated and extra answers save none', async () => {
  const f = fixture();
  for (const response of [clear, clear+'\nOLD 1: still there\nOLD 1: still there', clear+'\nOLD 2: still there']) {
    f.h.deps.makeApiLlm = () => async () => response;
    const out = await runSelfReviewCliCommand([],f.opts,f.h.deps);
    expect(out.failed).toBe(1); expect(readdirSync(f.dir).filter(n => n.startsWith('cell-'))).toEqual([]);
  }
  f.h.deps.makeApiLlm = () => async () => clear+'\nOLD 1: gone code.ts:1';
  const out = await runSelfReviewCliCommand([],f.opts,f.h.deps); expect(out.failed).toBe(0);
  const files = readdirSync(f.dir).filter(n => n.startsWith('cell-'));
  expect(files).toEqual([`cell-CELL-${f.main.slice(0,12)}.json`]);
  const record = JSON.parse(readFileSync(join(f.dir,files[0]!), 'utf8'));
  expect(record.oldFindings).toEqual([{id:'101:old',answer:{number:1,status:'gone',file:'code.ts',line:1}}]);
  expect(record.mainCommit).toBe(f.main); expect(out.results[0]?.clear).toBe(true);
});

test('still-there and new core findings are saved as nonclear records', async () => {
  const f = fixture(); f.h.deps.makeApiLlm = () => async () => 'VERDICT: FAIL\nMUST-FIX:\n- [core scene=regression] ordinary calls fail\nSHOULD-FIX:\nROW C1: kept code.ts:1\nOLD 1: still there';
  const out = await runSelfReviewCliCommand([],f.opts,f.h.deps);
  expect(out.failed).toBe(0); expect(out.results[0]?.clear).toBe(false);
  expect((out.results[0]?.newCoreFindings as string[]).length).toBeGreaterThan(0);
});


test('security-4, money and deletion cells refuse before constructing a reviewer', async () => {
  for (const title of ['security-4 cell','money cell','deletion cell']) {
    const f = fixture(title); const out = await runSelfReviewCliCommand([],f.opts,f.h.deps);
    expect(out.failed).toBe(1); expect(f.prompts).toEqual([]); expect(f.h.errs.join()).toContain('refused');
    expect(readdirSync(f.dir).filter(n => n.startsWith('cell-'))).toEqual([]);
  }
});

test('over-limit input refuses without a call; dry-run prints full size and file list without a call or record', async () => {
  const f = fixture();
  writeFileSync(join(f.repo,'code.ts'), 'export function ordinary() { return true; }\nexport function huge() { return "'+ 'x'.repeat(1100000) +'"; }\n');
  f.git('add','.'); f.git('commit','-qm','restore owned ordinary line'); f.git('update-ref','refs/remotes/origin/main',f.git('rev-parse','HEAD'));
  const large = await runSelfReviewCliCommand([],f.opts,f.h.deps);
  expect(large.failed).toBe(1); expect(f.h.errs.join()).toContain('input too large'); expect(f.prompts).toEqual([]);
  const dry = await runSelfReviewCliCommand([],{...f.opts,dryRun:true},f.h.deps);
  expect(dry.failed).toBe(0); expect(f.prompts).toEqual([]); expect(f.h.out.join()).toContain('inputBytes'); expect(f.h.out.join()).toContain('code.ts');
  expect(readdirSync(f.dir).filter(n => n.startsWith('cell-'))).toEqual([]);
});

test('GLM, denied ACP and an unavailable automatic reviewer refuse without a call', async () => {
  const f = fixture();
  expect((await runSelfReviewCliCommand([],{...f.opts,model:'openrouter/z-ai/glm-5.3'},f.h.deps)).failed).toBe(1);
  f.opts.reviewDenyBackends = ['claude'];
  expect((await runSelfReviewCliCommand([],{...f.opts,model:undefined,acp:true,acpBackend:'claude'},f.h.deps)).failed).toBe(1);
  f.h.deps.envModel = () => undefined;
  f.h.deps.decideReviewer = () => null;
  expect((await runSelfReviewCliCommand([],{...f.opts,model:undefined},f.h.deps)).failed).toBe(1);
  expect(f.prompts).toEqual([]);
});


test('fully replaced landing lines send the whole current implementation', async () => {
  const f = fixture();
  const current = 'export function ordinary() { return "current replacement"; }';
  writeFileSync(join(f.repo, 'code.ts'), current + '\n');
  f.git('add', '.'); f.git('commit', '-qm', 'replace all landing lines');
  f.git('update-ref', 'refs/remotes/origin/main', f.git('rev-parse', 'HEAD'));
  const out = await runSelfReviewCliCommand([], f.opts, f.h.deps);
  expect(out.failed).toBe(0); expect(f.prompts).toHaveLength(1);
  expect(f.prompts[0]).toContain(current);
});


test('a long touched function reaches the reviewer through its last behaviour line', async () => {
  const f = fixture('ordinary cell', 'export function ordinary() {\n  return true;\n}\n');
  const body = ['export function ordinary() {', ...Array.from({length: 157}, (_, i) => `  // step ${i}`), '  return "LAST-BEHAVIOUR";', '};'].join('\n');
  writeFileSync(join(f.repo, 'code.ts'), body + '\n');
  f.git('add', '.'); f.git('commit', '-qm', 'extend current function');
  f.git('update-ref', 'refs/remotes/origin/main', f.git('rev-parse', 'HEAD'));
  const out = await runSelfReviewCliCommand([], f.opts, f.h.deps);
  expect(out.failed).toBe(0); expect(f.prompts).toHaveLength(1);
  for (const line of body.split('\n')) expect(f.prompts[0]).toContain(line);
});


test('review times override file order and undated evidence never closes findings', () => {
  const f = fixture();
  for (const name of readdirSync(f.dir)) rmSync(join(f.dir, name));
  const save = (name: string, time: Record<string, number | string>, fixed: boolean) => writeFileSync(join(f.dir, name + '-101-saved.json'), JSON.stringify({pr:101,headCommit:f.main,reviewed:true,...time,findings:[{id:'ordered',class:'core',text:'ordered finding',fixed}]}));
  save('a-new-open', {at:'2026-12-24T02:00:00Z'}, false); save('z-old-fixed', {reviewedAt:Date.parse('2026-12-24T01:00:00Z')}, true);
  expect(measureCellReviewInput('CELL', undefined, f.repo, f.root).oldFindings).toEqual([{id:'101:ordered',text:'ordered finding'}]);
  save('zz-undated-fixed', {}, true);
  expect(measureCellReviewInput('CELL', undefined, f.repo, f.root).oldFindings).toHaveLength(1);
  save('a-new-open', {reviewedAt:200}, true); save('z-old-fixed', {at:100}, false);
  expect(measureCellReviewInput('CELL', undefined, f.repo, f.root).oldFindings).toEqual([]);
  save('undated-open', {}, false);
  expect(measureCellReviewInput('CELL', undefined, f.repo, f.root).oldFindings).toHaveLength(1);
});


test('dry run measures input before choosing an unavailable reviewer', async () => {
  const f = fixture();
  let choices = 0;
  f.h.deps.envModel = () => { throw Error('dry run must not inspect model configuration'); };
  f.h.deps.decideReviewer = () => { choices++; return null; };
  f.h.deps.makeApiLlm = () => { throw Error('dry run must not construct a model'); };
  const out = await runSelfReviewCliCommand([], {...f.opts,model:undefined,dryRun:true}, f.h.deps);
  expect(out.failed).toBe(0); expect(choices).toBe(0); expect(f.prompts).toEqual([]);
  const measurement = JSON.parse(f.h.out.at(-1)!);
  // The dry run states the size of the very prompt that a real run sends.
  let sent = '';
  f.h.deps.makeApiLlm = () => async prompt => { sent = prompt; return clear+'\nOLD 1: gone code.ts:1'; };
  await runSelfReviewCliCommand([], f.opts, f.h.deps);
  expect(measurement.inputBytes).toBe(Buffer.byteLength(sent));
  expect(measurement.files.map((f: {path:string}) => f.path)).toEqual(['code.ts']);
});


test('a touched function larger than the input cap refuses with its full size', async () => {
  const f = fixture('ordinary cell', 'export function ordinary() {\n  return true;\n}\n');
  const body = ['export function ordinary() {', ...Array.from({length:157}, (_, i) => `  // ${i} ${'x'.repeat(10000)}`), '  return "oversized tail";', '};'].join('\n');
  writeFileSync(join(f.repo, 'code.ts'), body + '\n');
  f.git('add', '.'); f.git('commit', '-qm', 'extend beyond reviewer limit');
  f.git('update-ref', 'refs/remotes/origin/main', f.git('rev-parse', 'HEAD'));
  const out = await runSelfReviewCliCommand([], f.opts, f.h.deps);
  expect(out.failed).toBe(1); expect(f.prompts).toEqual([]);
  const message = f.h.errs.join();
  expect(message).toContain('input too large');
  expect(Number(/\((\d+) >/.exec(message)?.[1])).toBeGreaterThan(Buffer.byteLength(body));
});


test('the live judge board projection preserves the command measurement inputs', () => {
  const f = fixture();
  const item = listChecklist('0.4.27', f.root).items.find(i => i.id === 'CELL')!;
  const projection = judgeCellInput({ ...item, body: 'ordinary body', source: '#101', doneCriterion: '' });
  expect(projection).toMatchObject({ body: 'ordinary body', source: '#101', doneCriterion: '' });
  const command = measureCellReviewInput('CELL', undefined, f.repo, f.root);
  const judge = measureCellReviewInput('CELL', f.main, f.repo, f.root, { row: judgeCellInput(item) });
  expect({ ...judge }).toEqual(command);
});


test('the command refuses a cited PR without a squash landing before constructing a reviewer', async () => {
  const f = fixture();
  add('0.4.27', { id: 'UNLANDED', title: 'ordinary unlanded cell', status: 'yellow', evidence: '#999',
    doneCriterion: 'The ordinary result is present', updatedAt: '2026-12-24T00:00:00Z', updatedBy: 'test' }, '0.4.26', '0.4.27');
  const out = await runSelfReviewCliCommand([], { ...f.opts, cell: 'UNLANDED' }, f.h.deps);
  expect(out.failed).toBe(1); expect(f.prompts).toEqual([]);
  expect(f.h.errs.join()).toContain('PR 999 has no landing on measured main');
  expect(readdirSync(f.dir).filter(n => n.startsWith('cell-'))).toEqual([]);
});
