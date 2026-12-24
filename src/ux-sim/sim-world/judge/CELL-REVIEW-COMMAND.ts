import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
// Real shipped CLI, local git and board/review stores. Only the reviewer is a scripted fake brain.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-REVIEW-COMMAND', title: 'One pinned cell review answers every old finding through the shipped command',
  async run(ctx) {
    const failures: string[] = [];
    const equal = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    // Mission runners can place their universe and TMPDIR inside the protected operating tree.
    // Keep the real write guard active and put this disposable board/repository outside that tree.
    const scratch = isInsideOpsRoot(ctx.universeRoot) ? (isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir()) : ctx.universeRoot;
    const root = mkdtempSync(join(scratch, 'cell-command-')), repo = join(root, 'repo');
    const childEnv: NodeJS.ProcessEnv = { ...process.env, TMPDIR: root };
    delete childEnv.ELANOUS_CONFIG_DIR;
    try {
      ctx.recorder.event('cell-command.fixture-root', { root, universeRoot: ctx.universeRoot });
      const source = resolve(import.meta.dir, '../../../..'), entry = join(source, 'bin/elanous.mjs');
      mkdirSync(repo);
      const put = (path: string, body: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), body); };
      const git = (...args: string[]) => {
        const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 30_000 });
        if (r.status !== 0) throw Error(`fixture git failed: ${r.stderr}`);
        return r.stdout.trim();
      };
      const commit = (message: string) => { git('add', '.'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
      git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@example.invalid');
      put('base.txt', 'base'); commit('base');
      put('src/ordinary.ts', 'export function ordinary() {\n  return true;\n}\n');
      put('src/replaced.ts', 'export function before() { return 1; }\n');
      put('src/same.ts', 'export const same = () => 1;\n');
      put('src/long.ts', 'export function long() {\n  return true;\n}\n');
      const a = commit('ordinary (#101)');
      put('src/permission.ts', 'export function canReadSecret(user) {\n  return true; // PLANTED-SECRET: ordinary unauthorised reads are allowed\n}\n');
      const b = commit('permission (#102)');
      put('src/row.ts', 'export function completion() {\n  return false; // PLANTED-ROW: C1 promises true\n}\n');
      const c = commit('completion (#103)');
      put('src/ordinary.ts', 'export function ordinary() {\n  return false; // PLANTED-REGRESSION: ordinary calls used to succeed\n}\n');
      put('src/replaced.ts', 'export function present() { return 2; }\nexport const again = () => 3;\n');
      const replacement = 'export const same = () => "CURRENT-SAME-EXPORT";';
      const longBody = ['export function long() {', ...Array.from({ length: 157 }, (_, i) => `  // current step ${i}`), '  return "TAIL-BEHAVIOUR";', '};'].join('\n');
      put('src/same.ts', replacement + '\n'); put('src/long.ts', longBody + '\n');
      const main = commit('current main repairs old finding but contains three core defects');
      git('update-ref', 'refs/remotes/origin/main', main);
      put('unrelated.txt', 'later unrelated change'); commit('later main');
      git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      const rows = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
        core: [{ id: 'C1', claim: 'completion() returns true', security4: 'none', proof: { kind: 'sim', ref: 'judge/CELL-REVIEW-COMMAND', status: 'new' } }],
        edges: [{ id: 'E1', case: 'wrong input refuses', expect: 'pinned', proof: { kind: 'sim', ref: 'judge/CELL-REVIEW-COMMAND', status: 'new' } }],
        universe: [{ id: 'U1', universe: 'test', event: 'shipped CLI', proof: { kind: 'sim', ref: 'judge/CELL-REVIEW-COMMAND', status: 'new' } }] };
      const seed = join(root, 'seed'); mkdirSync(seed);
      const fixture = join(root, 'fixture.ts');
      writeFileSync(fixture, `import { setElanousConfigDir } from ${JSON.stringify(join(source, 'src/elanous-config-dir.ts'))};\nimport { add } from ${JSON.stringify(join(source, 'src/release-loop/feature-store.ts'))};\nsetElanousConfigDir(process.env.ELANOUS_STATE_DIR!);\nconst rows = ${JSON.stringify(rows)};\nfor (const [id, title, contract] of [['CELL','ordinary cell',rows],['SECURITY','security-4 cell', {...rows, core: [{...rows.core[0],security4:'authz'}]}],['MONEY','money transfer cell',rows],['DELETION','deletion cell',rows],['CUSTOMER','customer data cell',{...rows,core:[{...rows.core[0],claim:'The customer output is readable'}]}],['LARGE','ordinary cell', {...rows, core: [{...rows.core[0],claim:'x'.repeat(1100000)}]}]]) add('0.4.27', {id,title,contract,status:'yellow',evidence:'#101 #102 #103',updatedAt:'2026-12-24T00:00:00Z',updatedBy:'scene'},'0.4.26','0.4.27');\n`);
      const setup = spawnSync(process.execPath, [fixture], { encoding: 'utf8', timeout: 30_000, env: { ...childEnv, ELANOUS_STATE_DIR: seed, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
      if (setup.status !== 0) throw Error(`fixture board setup failed: ${setup.stderr}`);
      mkdirSync(join(seed, 'review-results'));
      writeFileSync(join(seed, 'review-results', `prior-101-${a.slice(0, 12)}.json`), JSON.stringify({ pr: 101, headCommit: a, reviewed: true, verdict: 'fail',
        mustFix: ['old ordinary call fails'], findings: [{ id: 'old-one', class: 'core', text: 'old ordinary call fails', fixed: false }] }));
      const clear = 'VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none\nROW C1: kept src/ordinary.ts:1\nROW E1: kept src/ordinary.ts:1\nROW U1: kept src/ordinary.ts:1';
      const run = (name: string, cell: string, response: string, extra: string[] = [], noReviewer = false) => {
        const state = join(root, name); cpSync(seed, state, { recursive: true });
        const capture = join(state, 'model.jsonl');
        const offline = join(state, 'offline-bin'); mkdirSync(offline);
        for (const command of ['claude', 'codex', 'agy', 'gemini']) writeFileSync(join(offline, command), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
        const isolatedEnv: NodeJS.ProcessEnv = noReviewer ? { ...childEnv, HOME: state, XDG_CONFIG_HOME: state,
          CLAUDE_CONFIG_DIR: join(state, 'claude'), CODEX_HOME: join(state, 'codex'), PATH: offline + ':' + childEnv.PATH,
          ELANOUS_PR_REVIEW_MODEL: '' } : childEnv;

        const result = spawnElanousSync([`--test=${state}`, '--config-dir', state, 'self', 'review', '--cell', cell, '--commit', main, ...(noReviewer ? [] : ['--model', 'gpt-6-sol']), '--save', 'cell', '--json', ...extra],
          { cwd: repo, stateDir: state, encoding: 'utf8', timeout: 45_000, maxBuffer: 8 * 1024 * 1024, env: { ...isolatedEnv,
            ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM: '1',
            ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1', ELANOUS_TEST_FAKE_LLM_RESPONSE: response,
            ELANOUS_TEST_FAKE_LLM_SCRIPT: '', ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: '', ELANOUS_TEST_FAKE_LLM_CAPTURE: capture } }) as import('node:child_process').SpawnSyncReturns<string>;
        const calls = existsSync(capture) ? readFileSync(capture, 'utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s)) : [];
        const records = readdirSync(join(state, 'review-results')).filter(f => f.startsWith('cell-'));
        return { state, result, calls, records, prompt: calls.map(c => c.messages.map((m: {content: string}) => m.content).join('\n')).join('\n'), output: result.stdout + result.stderr };
      };
      const good = run('good', 'CELL', clear + '\nOLD 1: gone src/ordinary.ts:2');
      equal('C1.one-call', 1, good.calls.length);
      equal('U1.shipped-command', 0, good.result.status);
      equal('C1.one-record', [`cell-CELL-${main.slice(0, 12)}.json`], good.records);
      const saved = good.records.length === 1 ? JSON.parse(readFileSync(join(good.state, 'review-results', good.records[0]!), 'utf8')) : {};
      equal('C1.pinned-main', main, saved.mainCommit);
      equal('C1.three-landings', [{pr:101,landing:a},{pr:102,landing:b},{pr:103,landing:c}], saved.landings);
      equal('C1.old-answer', [{ id: '101:old-one', answer: { number: 1, status: 'gone', file: 'src/ordinary.ts', line: 2 } }], saved.oldFindings);
      const shipped = good.result.stdout.split('\n').filter(line => line.startsWith('{')).map(line => { try { return JSON.parse(line); } catch { return {}; } }).at(-1) ?? {};
      equal('U1.shipped-result', {cell:'CELL',mainCommit:main,landings:[{pr:101,landing:a},{pr:102,landing:b},{pr:103,landing:c}],reviewed:true}, {cell:shipped.cell,mainCommit:shipped.mainCommit,landings:shipped.landings,reviewed:shipped.reviewed});
      if (good.records.length === 1) equal('C1.owner-only', 0o600, statSync(join(good.state, 'review-results', good.records[0]!)).mode & 0o777);
      for (const [part, token] of Object.entries({ rows: 'completion() returns true', old: 'OLD 1', regression: 'PLANTED-REGRESSION', secret: 'PLANTED-SECRET', row: 'PLANTED-ROW', exports: 'present', arrow: 'again', files: 'src/replaced.ts', core: 'something that ordinarily worked is broken', road: 'a road in the code to secrets, permissions, deletion, money or customer data', falseGreen: 'a completion row that the code does not keep, so that green would be false', ordinary: 'ordinary situation in which it always happens', edge: 'rare combination' }))
        equal(`C1.input.${part}`, true, good.prompt.includes(token));
      equal('C1.input.exported-names', true, good.prompt.includes('FILE src/replaced.ts exports=["present","again"] remaining=false'));
      equal('P1.current-same-export', true, good.prompt.includes(replacement));
      equal('P2.whole-long-function', true, longBody.split('\n').every(line => good.prompt.includes(line)));
      equal('P2.tail-behaviour', true, good.prompt.includes('return "TAIL-BEHAVIOUR";'));

      for (const sha of [a,b,c,main]) equal(`C1.input.commit-${sha.slice(0,6)}`, true, good.prompt.includes(sha));
      // File order is deliberately the reverse of review time, including the legacy `at` field.
      const orderedFinding = { id: 'ordered', class: 'core', text: 'newer review keeps this open' };
      const review = (fixed: boolean, time: Record<string, number | string>) => JSON.stringify({pr:101,reviewed:true,...time,findings:[{...orderedFinding,fixed}]});
      writeFileSync(join(seed, 'review-results', 'a-101-new-open.json'), review(false, {at:'2026-12-24T02:00:00Z'}));
      writeFileSync(join(seed, 'review-results', 'z-101-old-fixed.json'), review(true, {reviewedAt:Date.parse('2026-12-24T01:00:00Z')}));
      const ordered = run('ordered', 'CELL', clear + '\nOLD 1: still there\nOLD 2: still there');
      equal('P3.shipped-command', 0, ordered.result.status);
      equal('P3.newer-open-in-prompt', true, ordered.prompt.includes('newer review keeps this open'));
      equal('P3.one-call', 1, ordered.calls.length);
      const orderedRecord = ordered.records.length === 1 ? JSON.parse(readFileSync(join(ordered.state, 'review-results', ordered.records[0]!), 'utf8')) : {};
      equal('P3.open-finding-saved', true, orderedRecord.oldFindings?.some((f: {id:string}) => f.id === '101:ordered') ?? false);
      rmSync(join(seed, 'review-results', 'a-101-new-open.json')); rmSync(join(seed, 'review-results', 'z-101-old-fixed.json'));
      const omitted = run('omitted', 'CELL', clear);
      equal('E1.omitted.calls', 1, omitted.calls.length); equal('E1.omitted.records', [], omitted.records);
      equal('E1.omitted.refused', true, omitted.output.includes('missing old finding 1'));
      for (const cell of ['SECURITY', 'MONEY', 'DELETION', 'CUSTOMER']) {
        const refused = run(cell, cell, clear);
        equal(`E1.${cell}.calls`, 0, refused.calls.length); equal(`E1.${cell}.records`, [], refused.records);
        equal(`E1.${cell}.reason`, true, /refused.*(?:security|money|deletion|customer)/i.test(refused.output));
      }
      const large = run('large', 'LARGE', clear);
      equal('E1.limit.calls', 0, large.calls.length); equal('E1.limit.records', [], large.records);
      equal('E1.limit.reason', true, large.output.includes('input too large'));
      const dry = run('dry', 'CELL', clear, ['--dry-run']);
      equal('U1.dry.calls', 0, dry.calls.length); equal('U1.dry.records', [], dry.records); equal('U1.dry.exit', 0, dry.result.status);
      equal('U1.dry.size-files', true, /inputBytes/.test(dry.output) && dry.output.includes('src/ordinary.ts'));
      const unavailable = run('unavailable', 'CELL', clear, [], true);
      equal('P4.no-reviewer.calls', 0, unavailable.calls.length);
      equal('P4.no-reviewer.refused', true, unavailable.result.status !== 0 && /No reviewer|none \(waiver path\)/.test(unavailable.output));
      const offlineDry = run('offline-dry', 'CELL', clear, ['--dry-run'], true);
      equal('P4.dry-no-reviewer.exit', 0, offlineDry.result.status);
      equal('P4.dry-no-reviewer.size-files', true, /inputBytes/.test(offlineDry.output) && offlineDry.output.includes('src/same.ts'));
      equal('P4.dry-no-reviewer.calls', 0, offlineDry.calls.length);
      equal('P4.dry-no-reviewer.records', [], offlineDry.records);
      ctx.recorder.event('cell-command', { main, landings: [a,b,c], failures, calls: good.calls.length, records: good.records });
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
