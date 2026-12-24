import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
// Shipped CLI with disposable git/board stores; the provider boundary records the complete prompt.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [1, 2, 3, 4].map((point): SimWorldScenario => ({
  id: `CELL-REVIEW-COMMAND-P${point}`, title: `Cell review command product regression ${point}`,
  async run(ctx) {
    const scratch = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
    const root = mkdtempSync(join(scratch, `cell-part-${point}-`));
    const repo = join(root, 'repo'), state = join(root, 'state'), offline = join(root, 'offline');
    const failures: string[] = [];
    const check = (name: string, ok: boolean) => { if (!ok) failures.push(`P${point}.${name}: expected true, observed false`); };
    try {
      for (const path of [repo, state, offline]) mkdirSync(path);
      const git = (...args: string[]) => {
        const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 30_000 });
        if (r.status !== 0) throw Error(`fixture git: ${r.stderr}`);
        return r.stdout.trim();
      };
      const commit = (message: string) => { git('add', '.'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
      git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@example.invalid');
      const path = join(repo, 'cell.ts');
      writeFileSync(path, 'export function cell() {\n  return true;\n}\n');
      const landing = commit('cell (#101)');
      const current = point === 2
        ? ['export function cell() {', ...Array.from({length:157}, (_, i) => `  // current step ${i}`), '  return "LAST-LINE-BEHAVIOUR";', '};'].join('\n')
        : 'export function cell() { return "ALL-LINES-REPLACED"; }';
      writeFileSync(path, current + '\n');
      const main = commit('replace landed implementation'); git('update-ref', 'refs/remotes/origin/main', main);
      const source = resolve(import.meta.dir, '../../../..'), entry = join(source, 'bin/elanous.mjs');
      const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: root, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
      delete env.ELANOUS_CONFIG_DIR;
      const setupPath = join(root, 'board.ts');
      writeFileSync(setupPath, `import { setElanousConfigDir } from ${JSON.stringify(join(source, 'src/elanous-config-dir.ts'))};\nimport { add } from ${JSON.stringify(join(source, 'src/release-loop/feature-store.ts'))};\nsetElanousConfigDir(process.env.ELANOUS_STATE_DIR!);\nadd('0.4.27',{id:'CELL',title:'ordinary cell',status:'yellow',evidence:'#101',doneCriterion:'C1: review all current cell code',updatedAt:'2026-12-24T00:00:00Z',updatedBy:'scene'},'0.4.26','0.4.27');\n`);
      const setup = spawnSync(process.execPath, [setupPath], { env, encoding: 'utf8', timeout: 30_000 });
      if (setup.status !== 0) throw Error(`fixture board: ${setup.stderr}`);
      const reviews = join(state, 'review-results'); mkdirSync(reviews);
      if (point === 3) {
        const finding = {id:'chronology',class:'core',text:'NEWER-REVIEW-KEEPS-OPEN'};
        writeFileSync(join(reviews, 'a-new-open.json'), JSON.stringify({pr:101,reviewed:true,at:'2026-12-24T02:00:00Z',findings:[{...finding,fixed:false}]}));
        writeFileSync(join(reviews, 'z-old-fixed.json'), JSON.stringify({pr:101,reviewed:true,reviewedAt:Date.parse('2026-12-24T01:00:00Z'),findings:[{...finding,fixed:true}]}));
      }
      const capture = join(root, 'model.jsonl');
      for (const command of ['claude', 'codex', 'agy', 'gemini']) writeFileSync(join(offline, command), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
      const modelEnv: NodeJS.ProcessEnv = { ...env, ELANOUS_LLM_MODE:'fake', ELANOUS_TEST_FAKE_LLM:'1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER:'1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE:'VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none\nROW C1: kept cell.ts:1' + (point === 3 ? '\nOLD 1: still there' : ''),
        ELANOUS_TEST_FAKE_LLM_SCRIPT:'', ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES:'', ELANOUS_TEST_FAKE_LLM_CAPTURE:capture,
        ...(point === 4 ? {HOME:state,XDG_CONFIG_HOME:state,CLAUDE_CONFIG_DIR:join(state,'claude'),CODEX_HOME:join(state,'codex'),PATH:offline+':'+env.PATH,ELANOUS_PR_REVIEW_MODEL:''} : {}) };
      const args = [`--test=${state}`, '--config-dir', state, 'self', 'review', '--cell', 'CELL', '--save', 'cell', '--json',
        ...(point === 4 ? [] : ['--model', 'gpt-6-sol'])];
      const run = (extra: string[] = []) => spawnElanousSync([...args, ...extra], {cwd:repo,stateDir:state,env:modelEnv,encoding:'utf8',timeout:45_000,maxBuffer:8*1024*1024}) as import('node:child_process').SpawnSyncReturns<string>;
      if (point === 4) {
        const unavailable = run();
        check('reviewer-unavailable', unavailable.status !== 0 && /No reviewer|none \(waiver path\)/.test(unavailable.stdout + unavailable.stderr));
      }
      const result = run(point === 4 ? ['--dry-run'] : []);
      const output = result.stdout + result.stderr;
      const calls = existsSync(capture) ? readFileSync(capture, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
      const prompt = calls.map(call => call.messages.map((m: {content:string}) => m.content).join('\n')).join('\n');
      const records = readdirSync(reviews).filter(name => name.startsWith('cell-'));
      if (point === 1) check('whole-current-implementation', prompt.includes(current));
      if (point === 2) {
        check('whole-160-line-function', current.split('\n').every(line => prompt.includes(line)));
        check('last-line-behaviour', prompt.includes('return "LAST-LINE-BEHAVIOUR";'));
      }
      if (point === 3) check('newer-open-in-prompt', prompt.includes('NEWER-REVIEW-KEEPS-OPEN'));
      if (point === 4) check('size-and-files-without-reviewer', /inputBytes/.test(output) && output.includes('cell.ts'));
      check('command-exit', result.status === 0);
      check('model-call-count', calls.length === (point === 4 ? 0 : 1));
      check('saved-record-count', records.length === (point === 4 ? 0 : 1));
      if (point === 3 && records.length === 1) {
        const saved = JSON.parse(readFileSync(join(reviews, records[0]!), 'utf8'));
        check('newer-open-in-record', saved.oldFindings.some((f: {id:string;answer:{status:string}}) => f.id === '101:chronology' && f.answer.status === 'still there'));
      }
      ctx.recorder.event('cell-command-part', {point,main,landing,failures,calls:calls.length});
      return failures.length ? simWorldFailure(failures.join('\u2028')) : {ok:true};
    } finally { rmSync(root, {recursive:true,force:true}); }
  },
}));
