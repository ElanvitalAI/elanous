import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { catalogModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-SHOWS-NEIGHBOR-FILES',
    title: 'Report neighbor files opened outside the changed-file set and mark shallow passing reviews',
    // Nothing here depends on the engine that drives the scene: one run per seed is enough.
    engines: ['legacy'],
    async run(ctx) {
      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      const prevStateDirSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      const repo = join(ctx.universeRoot, 'repo');
      const state = join(ctx.universeRoot, 'state');
      mkdirSync(repo, { recursive: true });
      mkdirSync(state, { recursive: true });
      process.env.ELANOUS_STATE_DIR = state;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';

      const git = (args: string[]) => {
        const result = spawnSync('git', ['-C', repo, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], { encoding: 'utf8' });
        return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
      };
      const mustGit = (args: string[]) => {
        const result = git(args);
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
      };

      try {
        mustGit(['init', '-q', '-b', 'main']);
        writeFileSync(join(repo, 'change.ts'), 'export const v = 1;\n');
        for (const name of ['edited.ts', 'unreadable.ts']) writeFileSync(join(repo, name), 'export {};\n');
        for (let i = 1; i <= 9; i++) writeFileSync(join(repo, `n${i}.ts`), `export const n${i} = ${i};\n`);
        mustGit(['add', '.']);
        mustGit(['commit', '-qm', 'base']);
        const base = mustGit(['rev-parse', 'HEAD']);
        mustGit(['update-ref', 'refs/remotes/origin/main', base]);
        writeFileSync(join(repo, 'change.ts'), 'export const v = 2;\n');
        mustGit(['add', '.']);
        mustGit(['commit', '-qm', 'change']);
        const head = mustGit(['rev-parse', 'HEAD']);
        mustGit(['update-ref', 'refs/heads/feature/neighbor', head]);
        mustGit(['config', `url.${repo}.insteadOf`, 'https://github.com/fixture/fixture.git']);

        const passResponse = [
          'VERDICT: PASS',
          'MUST-FIX: none',
          'SHOULD-FIX: none',
          'REQUIREMENT-CHECK:',
          '- goal: ok',
          '- split: ok',
          '- universe: ok',
          '- coreEdge: ok',
        ].join('\n');
        // One command reviews three pull requests: a shallow pass, a deep pass and a failed review. The text of each tells the fake agent which one it reads.
        const failResponse = 'VERDICT: FAIL\nMUST-FIX:\n- real defect\nSHOULD-FIX: none';
        const expectedNames = ['n1.ts', 'n2.ts', 'n3.ts', 'n4.ts'];
        const deep = ['n1.ts', 'n2.ts', 'n3.ts', 'n4.ts', 'n5.ts', 'n6.ts', 'n7.ts', 'n8.ts', 'n9.ts'];
        const cases = {
          50750: { title: 'neighbor-case-shallow', reads: ['change.ts', 'n1.ts', 'n2.ts', 'n3.ts', 'n4.ts', 'sub/../change.ts', 'sub/../n1.ts'], answer: passResponse },
          50751: { title: 'neighbor-case-deep', reads: deep, answer: passResponse },
          50752: { title: 'neighbor-case-failed', reads: ['n1.ts', 'n2.ts'], answer: failResponse },
        } as const;
        const repoIdentity = { name: 'fixture', full_name: 'fixture/fixture', owner: { login: 'fixture' } };
        const restPr = (number: string, title: string) => ({ number: Number(number), title, body: `Check the change of ${title}`, state: 'open', merged: false,
          html_url: `https://github.com/fixture/fixture/pull/${number}`,
          head: { sha: head, ref: 'feature/neighbor', repo: repoIdentity }, base: { sha: base, ref: 'main', repo: repoIdentity } });

        // The app is copied into the universe. Only the ACP child and GitHub/subscription
        // boundaries are fake; the command, index.ts factories, and self-review seam are real.
        const shipped = resolve(import.meta.dir, '../../../..');
        const cliTree = join(ctx.universeRoot, 'cli');
        mkdirSync(cliTree, { recursive: true });
        for (const name of readdirSync(shipped)) {
          if (['src', 'bin', 'node_modules', '.git'].includes(name)) continue;
          symlinkSync(join(shipped, name), join(cliTree, name));
        }
        // The scenes are most of src and the command does not run them: that folder is a link.
        const scenes = join(shipped, 'src/ux-sim');
        for (const name of ['src', 'bin']) cpSync(join(shipped, name), join(cliTree, name), { recursive: true, filter: from => from !== scenes });
        symlinkSync(scenes, join(cliTree, 'src/ux-sim'));
        const modules = join(cliTree, 'node_modules');
        mkdirSync(join(modules, '.bin'), { recursive: true });
        for (const name of readdirSync(join(shipped, 'node_modules'))) {
          if (name !== '.bin') symlinkSync(join(shipped, 'node_modules', name), join(modules, name));
        }
        const fakeBin = join(ctx.universeRoot, 'fake-bin');
        mkdirSync(fakeBin, { recursive: true });
        const executable = (path: string, text: string) => writeFileSync(path, text, { mode: 0o755 });
        executable(join(modules, '.bin', 'claude-agent-acp'), `#!${process.execPath}\n` + `
const input = require('node:readline').createInterface({input:process.stdin});
const send = x => console.log(JSON.stringify(x));
const cases = ${JSON.stringify(Object.values(cases))};
let cwd = '';
input.on('line', line => {
  const m = JSON.parse(line), id = m.id, p = m.params || {};
  const reply = result => send({jsonrpc:'2.0',id,result});
  if (m.method === 'initialize') reply({protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}},agentInfo:{name:'fixture',version:'1'}});
  else if (m.method === 'session/new') cwd = p.cwd, reply({sessionId:'fixture',models:{currentModelId:${JSON.stringify(catalogModelId('claude.flagship'))},availableModels:[{modelId:${JSON.stringify(catalogModelId('claude.flagship'))},name:'Fixture Model'}]}});
  else if (m.method === 'session/prompt') {
    const asked = JSON.stringify(p.prompt), mine = cases.filter(c => asked.includes(c.title));
    if (mine.length !== 1) throw Error('the prompt must name one pull request');
    const { reads: names, answer } = mine[0];
    const update = u => send({jsonrpc:'2.0',method:'session/update',params:{sessionId:p.sessionId,update:u}});
    // Every second read is announced first and finished by a later update, with its whole path.
    for (const [i, name] of names.entries()) {
      const later = i % 2 === 1, toolCallId = 'read-'+i;
      update({sessionUpdate:'tool_call',toolCallId,title:'Read file',kind:'read',status:later?'in_progress':'completed',rawInput:{file_path:later?require('node:path').join(cwd,name):name}});
      if (later) update({sessionUpdate:'tool_call_update',toolCallId,status:'completed'});
    }
    // An edit or a failed read is never an opened neighbor file.
    update({sessionUpdate:'tool_call',toolCallId:'edit-ignored',title:'Edit file',kind:'edit',status:'completed',rawInput:{file_path:'edited.ts'}});
    update({sessionUpdate:'tool_call',toolCallId:'failed-read-ignored',title:'Read file',kind:'read',status:'failed',rawInput:{file_path:'unreadable.ts'}});
    send({jsonrpc:'2.0',method:'session/update',params:{sessionId:p.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:answer}}}});
    reply({stopReason:'end_turn'});
  } else if (id !== undefined) reply({});
});
`);
        executable(join(fakeBin, 'gh'), `#!/bin/sh\ncase "$*" in\n${Object.entries(cases).map(([number, { title }]) => `*${number}*) printf '%s\\n' '${JSON.stringify(restPr(number, title))}' ;;`).join('\n')}\n*) echo '{}' ;;\nesac\n`);
        executable(join(fakeBin, 'teamclaude'), `#!/bin/sh\nif [ "$1" = env ]; then echo 'export ANTHROPIC_BASE_URL=http://127.0.0.1:1'; else echo '{"accounts":[{"name":"fixture","type":"oauth","status":"active","disabled":false,"quota":{"unified5h":0,"unified7d":0}}],"currentAccount":"fixture"}'; fi\n`);

        let runNumber = 0;
        const runCli = (lane: 'explicit' | 'role', prs: readonly string[], json: boolean): Promise<{ status: number | null; stdout: string; stderr: string }> => {
          const root = join(ctx.universeRoot, `cli-${lane}-${++runNumber}`);
          mkdirSync(root, { recursive: true });
          writeFileSync(join(root, 'config.json'), JSON.stringify(lane === 'role' ? { roleLlm: { reviewer: { provider: 'claude-acp', executor: 'cct' } } } : {}));
          const env: NodeJS.ProcessEnv = {
            ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_REVIEW_PLACED: '1',
            PATH: `${fakeBin}:${process.env.PATH}`,
          };
          for (const name of ['ELANOUS_CAPSULE_PROD_DISPATCH', 'ELANOUS_PR_REVIEW_MODEL', 'ELANOUS_REVIEW_BRAIN', 'ELANOUS_REVIEW_OUTBOX', 'CLAUDE_CONFIG_DIR', 'ELANOUS_REVIEW_CLAUDE_ACCOUNT']) delete env[name];
          const args = ['--config-dir', root, 'self', 'review', ...prs, ...(json ? ['--json'] : []), '--full', '--no-context-pack', ...(lane === 'explicit' ? ['--acp', '--acp-backend', 'claude'] : [])];
          const child = spawnElanous(args, { bin: join(cliTree, 'bin/elanous.mjs'), stateDir: root, cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000 });
          return new Promise((done, fail) => {
            let stdout = '', stderr = '';
            child.stdout!.on('data', chunk => { stdout += String(chunk); });
            child.stderr!.on('data', chunk => { stderr += String(chunk); });
            child.on('error', fail);
            child.on('close', status => done({ status, stdout, stderr }));
          });
        };
        // One pull request is printed as an object, several as a list.
        const rowsOf = (stdout: string) => stdout.split('\n').filter(line => /^\s*[[{]/.test(line)).flatMap<Record<string, unknown>>(line => JSON.parse(line) as Record<string, unknown> | Record<string, unknown>[]);
        const shallowScreen = /Neighbor files opened outside diff: 4 \(n1\.ts, n2\.ts, n3\.ts, n4\.ts\) — shallow review \(opened 4 < policy min 6\)/;
        const isShallow = (row: Record<string, unknown> | undefined, source: string) => {
          assert.ok(row, 'the shallow review must have a row');
          assert.equal(row.reviewed, true);
          assert.equal(row.verdict, 'pass');
          assert.equal(row.reviewRoute, 'acp');
          assert.equal(row.reviewerSource, source);
          assert.equal(row.neighborFilesCount, expectedNames.length);
          assert.deepEqual(row.neighborFiles, expectedNames);
          assert.equal(row.neighborFilesPolicyMin, 6);
          assert.equal(row.shallowReview, true);
        };

        // The installed command runs three times, side by side: all three cases as JSON, all three on the screen, and
        // the shallow one through the reviewer of the configuration. The fake agent only sends tool events;
        // nothing here writes the values that are checked.
        const all = Object.keys(cases);
        const [jsonRun, screenRun, roleRun] = await Promise.all([runCli('explicit', all, true), runCli('explicit', all, false), runCli('role', ['50750'], true)]);
        const rows = rowsOf(jsonRun.stdout);
        const rowOf = (pr: string) => rows.find(row => String(row.pr) === pr);
        assert.ok(all.every(rowOf), `one row per pull request: ${jsonRun.stdout}\n${jsonRun.stderr}`);
        isShallow(rowOf('50750'), 'cli');
        const deepRow = rowOf('50751')!;
        assert.equal(deepRow.verdict, 'pass');
        assert.equal(deepRow.neighborFilesCount, 9);
        assert.deepEqual(deepRow.neighborFiles, deep);
        assert.equal(deepRow.shallowReview, false);
        const failRow = rowOf('50752')!;
        assert.equal(failRow.verdict, 'fail');
        assert.equal(failRow.neighborFilesCount, 2);
        assert.deepEqual(failRow.neighborFiles, ['n1.ts', 'n2.ts']);
        assert.equal(failRow.shallowReview, false);

        const screenOf = (pr: string) => screenRun.stdout.split('━━ PR ').find(part => part.startsWith(`${pr} `)) ?? assert.fail(`no screen of ${pr}: ${screenRun.stdout}\n${screenRun.stderr}`);
        assert.match(screenOf('50750'), shallowScreen);
        assert.match(screenOf('50751'), /Neighbor files opened outside diff: 9 \(n1\.ts, n2\.ts, n3\.ts, n4\.ts, n5\.ts, n6\.ts, n7\.ts, n8\.ts, n9\.ts\)/);
        assert.doesNotMatch(screenOf('50751'), /shallow review/);
        assert.doesNotMatch(screenOf('50752'), /shallow review/);

        assert.equal(roleRun.status, 0, `${roleRun.stdout}\n${roleRun.stderr}`);
        isShallow(rowsOf(roleRun.stdout).at(-1), 'role-config');

        ctx.recorder.event('neighbor-files', { shallowCount: 4, shallowReview: true, deepCount: 9, deepShallowReview: false, failShallowReview: false });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('neighbor-files-check-failed', error instanceof Error ? error.message : String(error));
      } finally {
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
        if (prevStateDirSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
        else process.env.ELANOUS_STATE_DIR_SOURCE = prevStateDirSource;
      }
    },
  },
];
