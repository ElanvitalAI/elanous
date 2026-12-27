import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AcpAgent } from '../../../acp/client.js';
import { makeAcpReviewLLM } from '../../../agent-substrate/acp-reviewer.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function syntheticReviewAgent(cwd: string, filesToRead: readonly string[], responseText: string) {
  return {
    async start() {},
    async newSession() { return 'sim-neighbor-files'; },
    async prompt(_session, _blocks, update) {
      let idx = 0;
      for (const file of filesToRead) {
        const toolCallId = `read-${++idx}`;
        update({
          sessionUpdate: 'tool_call',
          toolCallId,
          title: 'Read file',
          kind: 'read',
          status: 'in_progress',
          rawInput: { file_path: join(cwd, file) },
        } as Parameters<typeof update>[0]);
        update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' } as Parameters<typeof update>[0]);
      }
      // An edit or failed read must never be counted as an opened neighbor file.
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'edit-ignored',
        title: 'Edit file',
        kind: 'edit',
        status: 'completed',
        rawInput: { file_path: join(cwd, 'ignored-edit.ts') },
      } as Parameters<typeof update>[0]);
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'failed-read-ignored',
        title: 'Read file',
        kind: 'read',
        status: 'failed',
        rawInput: { file_path: join(cwd, 'ignored-failed.ts') },
      } as Parameters<typeof update>[0]);
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: responseText } });
      return { stopReason: 'end_turn' };
    },
    async cancel() {},
    async stop() {},
  } satisfies Pick<AcpAgent, 'start' | 'newSession' | 'prompt' | 'cancel' | 'stop'>;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-SHOWS-NEIGHBOR-FILES',
    title: 'Report neighbor files opened outside the changed-file set and mark shallow passing reviews',
    async run(ctx) {
      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      const prevStateDirSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      const repo = join(ctx.universeRoot, 'repo');
      const state = join(ctx.universeRoot, 'state');
      mkdirSync(repo, { recursive: true });
      mkdirSync(state, { recursive: true });
      process.env.ELANOUS_STATE_DIR = state;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';

      const mustGit = (args: string[]) => {
        const r = git(args);
        assert.equal(r.status, 0, r.stderr);
        return r.stdout.trim();
      };
      const git = (args: string[]) => {
        const gitResult = spawnSync('git', ['-C', repo, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], { encoding: 'utf8' });
        return { status: gitResult.status, stdout: gitResult.stdout ?? '', stderr: gitResult.stderr ?? '' };
      };

      try {
        mustGit(['init', '-q', '-b', 'main']);
        writeFileSync(join(repo, 'change.ts'), 'export const v = 1;\n');
        for (let i = 1; i <= 9; i++) writeFileSync(join(repo, `n${i}.ts`), `export const n${i} = ${i};\n`);
        mustGit(['add', '.']);
        mustGit(['commit', '-qm', 'base']);
        const base = mustGit(['rev-parse', 'HEAD']);
        mustGit(['update-ref', 'refs/remotes/origin/main', base]);

        writeFileSync(join(repo, 'change.ts'), 'export const v = 2;\n');
        mustGit(['add', '.']);
        mustGit(['commit', '-qm', 'change']);
        const head = mustGit(['rev-parse', 'HEAD']);

        const runCase = async (pr: string, filesToRead: readonly string[], responseText: string, json: boolean) => {
          const h = harness({ reviews: [] });
          const gh = h.deps.gh;
          h.deps.gh = (args, timeout) => {
            if (args[0] === 'pr' && args.includes('--json')) {
              const answer = gh(args, timeout);
              try {
                const row = JSON.parse(answer.stdout) as Record<string, unknown>;
                if ('headRefOid' in row) row.headRefOid = head;
                if ('baseRefOid' in row) row.baseRefOid = base;
                if ('headRefName' in row) row.headRefName = 'feature/neighbor';
                return { ...answer, stdout: JSON.stringify(row) };
              } catch {
                return answer;
              }
            }
            return gh(args, timeout);
          };
          h.deps.reviewRepositoryPath = repo;
          h.deps.git = (args) => args[0] === 'ls-remote'
            ? { status: 0, stdout: `${head}\trefs/heads/feature/neighbor\n`, stderr: '' }
            : git(args);
          h.deps.reviewPullRequest = (input, llm) => reviewPullRequest(input, llm);
          h.deps.makeAcpLlm = (o) => makeAcpReviewLLM({
            cwd: o.cwd ?? repo,
            backend: o.backend,
            timeoutMs: o.timeoutMs,
            onResolved: o.onResolved,
            onOpenedFiles: o.onOpenedFiles,
            createAgent: () => syntheticReviewAgent(o.cwd ?? repo, filesToRead, responseText) as unknown as AcpAgent,
          });
          const outcome = await runSelfReviewCliCommand(
            [pr],
            { ...OPTS, acp: true, acpBackend: 'claude', json, noContextPack: true },
            h.deps,
          );
          return { outcome, screen: h.out.join('\n'), errs: h.errs.join('\n') };
        };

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

        // Exercise the shipped entry's two factories. A private copy keeps the fake ACP binary
        // out of the host install; GitHub and the subscription service are outside the universe.
        const shipped = resolve(import.meta.dir, '../../../..');
        const cliTree = join(ctx.universeRoot, 'cli');
        mkdirSync(cliTree, { recursive: true });
        for (const name of readdirSync(shipped)) {
          if (['src', 'bin', 'node_modules', '.git'].includes(name)) continue;
          symlinkSync(join(shipped, name), join(cliTree, name));
        }
        for (const name of ['src', 'bin']) cpSync(join(shipped, name), join(cliTree, name), { recursive: true });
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
input.on('line', line => {
  const m = JSON.parse(line), id = m.id, p = m.params || {};
  const reply = result => send({jsonrpc:'2.0',id,result});
  if (m.method === 'initialize') reply({protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}},agentInfo:{name:'fixture',version:'1'}});
  else if (m.method === 'session/new') reply({sessionId:'fixture',models:{currentModelId:'claude-'+'opus-5-5',availableModels:[{modelId:'claude-'+'opus-5-5',name:'Claude Opus 5.5'}]}});
  else if (m.method === 'session/prompt') {
    for (const [i, name] of ['change.ts','n1.ts','n2.ts','n3.ts','n4.ts','sub/../change.ts','sub/../n1.ts'].entries()) {
      const update = {sessionUpdate:'tool_call',toolCallId:'read-'+i,title:'Read file',kind:'read',status:'completed',rawInput:{file_path:name}};
      send({jsonrpc:'2.0',method:'session/update',params:{sessionId:p.sessionId,update}});
    }
    send({jsonrpc:'2.0',method:'session/update',params:{sessionId:p.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:${JSON.stringify(passResponse)}}}}});
    reply({stopReason:'end_turn'});
  } else if (id !== undefined) reply({});
});
`);
        // The source branch lives in the fixture repository; git remains real and never reaches GitHub.
        mustGit(['update-ref', 'refs/heads/feature/neighbor', head]);
        mustGit(['config', `url.${repo}.insteadOf`, 'https://github.com/fixture/fixture.git']);
        const repoIdentity = { name: 'fixture', full_name: 'fixture/fixture', owner: { login: 'fixture' } };
        const restPr = { number: 50750, title: 'neighbor review', body: 'Check the change', state: 'open', merged: false,
          html_url: 'https://github.com/fixture/fixture/pull/50750',
          head: { sha: head, ref: 'feature/neighbor', repo: repoIdentity }, base: { sha: base, ref: 'main', repo: repoIdentity } };
        executable(join(fakeBin, 'gh'), `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(restPr)}'\n`);
        executable(join(fakeBin, 'teamclaude'), `#!/bin/sh\nif [ "$1" = env ]; then echo 'export ANTHROPIC_BASE_URL=http://127.0.0.1:1'; else echo '{"accounts":[{"name":"fixture","type":"oauth","status":"active","disabled":false,"quota":{"unified5h":0,"unified7d":0}}],"currentAccount":"fixture"}'; fi\n`);
        for (const lane of ['explicit', 'role'] as const) {
          const root = join(ctx.universeRoot, `cli-${lane}`);
          mkdirSync(root, { recursive: true });
          writeFileSync(join(root, 'config.json'), JSON.stringify(lane === 'role' ? { roleLlm: { reviewer: { provider: 'claude-acp', executor: 'cct' } } } : {}));
          const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_REVIEW_PLACED: '1', PATH: `${fakeBin}:${process.env.PATH}` };
          for (const name of ['ELANOUS_PR_REVIEW_MODEL', 'ELANOUS_REVIEW_BRAIN', 'ELANOUS_REVIEW_OUTBOX', 'CLAUDE_CONFIG_DIR', 'ELANOUS_REVIEW_CLAUDE_ACCOUNT']) delete env[name];
          const args = ['--config-dir', root, 'self', 'review', '50750', '--json', '--full', '--no-context-pack', ...(lane === 'explicit' ? ['--acp', '--acp-backend', 'claude'] : [])];
          const r = spawnElanousSync(args, { bin: join(cliTree, 'bin/elanous.mjs'), stateDir: root, cwd: repo, env, encoding: 'utf8', timeout: 90_000, maxBuffer: 12 * 1024 * 1024 });
          assert.equal(r.status, 0, `${lane}: expected CLI success, observed status=${r.status}, stdout=${r.stdout}, stderr=${r.stderr}`);
          const row = JSON.parse(String(r.stdout).trim().split('\n').reverse().find(line => line.startsWith('{')) ?? '{}') as Record<string, unknown>;
          assert.equal(row.reviewed, true, `${lane}: expected reviewed=true, observed ${JSON.stringify(row)}`);
          assert.equal(row.verdict, 'pass', `${lane}: expected verdict=pass, observed ${JSON.stringify(row)}`);
          assert.equal(row.invalid, false, `${lane}: expected valid review, observed ${JSON.stringify(row)}`);
          assert.equal(row.reviewRoute, 'acp', `${lane}: expected ACP review, observed ${JSON.stringify(row)}`);
          assert.equal(row.reviewerSource, lane === 'role' ? 'role-config' : 'cli', `${lane}: expected reviewer source, observed ${JSON.stringify(row)}`);
          assert.equal(row.neighborFilesCount, 4, `${lane}: expected neighborFilesCount=4, observed ${JSON.stringify(row)}`);
          assert.deepEqual(row.neighborFiles, ['n1.ts', 'n2.ts', 'n3.ts', 'n4.ts'], `${lane}: expected neighborFiles n1..n4, observed ${JSON.stringify(row)}`);
          assert.equal(row.neighborFilesPolicyMin, 6, `${lane}: expected policy minimum=6, observed ${JSON.stringify(row)}`);
          assert.equal(row.shallowReview, true, `${lane}: expected shallowReview=true, observed ${JSON.stringify(row)}`);
        }

        // 1. Shallow pass (#50750: 4 neighbor files + changed file) -> count 4, names listed, shallowReview=true
        const shallowReads = ['change.ts', 'n1.ts', 'n2.ts', 'n3.ts', 'n4.ts'];
        const shallowJson = await runCase('50750', shallowReads, passResponse, true);
        const shallowRow = shallowJson.outcome.results[0] as Record<string, unknown>;
        assert.equal(shallowRow?.reviewed, true, `expected reviewed=true, got ${JSON.stringify(shallowRow)} ${shallowJson.errs}`);
        assert.equal(shallowRow?.neighborFilesCount, 4, `expected count=4, got ${JSON.stringify(shallowRow)}`);
        assert.deepEqual(shallowRow?.neighborFiles, ['n1.ts', 'n2.ts', 'n3.ts', 'n4.ts'], `expected names, got ${JSON.stringify(shallowRow)}`);
        assert.equal(shallowRow?.neighborFilesPolicyMin, 6, `expected policyMin=6, got ${JSON.stringify(shallowRow)}`);
        assert.equal(shallowRow?.shallowReview, true, `expected shallowReview=true, got ${JSON.stringify(shallowRow)}`);

        const shallowScreen = await runCase('50750', shallowReads, passResponse, false);
        assert.match(shallowScreen.screen, /Neighbor files opened outside diff: 4 \(n1\.ts, n2\.ts, n3\.ts, n4\.ts\) — shallow review \(opened 4 < policy min 6\)/);

        // 2. Deep pass (#50750 follow-up: 9 neighbor files) -> count 9, names listed, shallowReview=false
        const deepReads = ['n1.ts', 'n2.ts', 'n3.ts', 'n4.ts', 'n5.ts', 'n6.ts', 'n7.ts', 'n8.ts', 'n9.ts'];
        const deepJson = await runCase('50751', deepReads, passResponse, true);
        const deepRow = deepJson.outcome.results[0] as Record<string, unknown>;
        assert.equal(deepRow?.neighborFilesCount, 9);
        assert.deepEqual(deepRow?.neighborFiles, deepReads);
        assert.equal(deepRow?.shallowReview, false);

        const deepScreen = await runCase('50751', deepReads, passResponse, false);
        assert.match(deepScreen.screen, /Neighbor files opened outside diff: 9 \(n1\.ts, n2\.ts, n3\.ts, n4\.ts, n5\.ts, n6\.ts, n7\.ts, n8\.ts, n9\.ts\)/);
        assert.doesNotMatch(deepScreen.screen, /shallow review/);

        // 3. Failing review with < 6 neighbors -> not marked shallowReview
        const failJson = await runCase('50752', ['n1.ts', 'n2.ts'], 'VERDICT: FAIL\nMUST-FIX:\n- real defect\nSHOULD-FIX: none', true);
        const failRow = failJson.outcome.results[0] as Record<string, unknown>;
        assert.equal(failRow?.verdict, 'fail');
        assert.equal(failRow?.neighborFilesCount, 2);
        assert.deepEqual(failRow?.neighborFiles, ['n1.ts', 'n2.ts']);
        assert.equal(failRow?.shallowReview, false);

        ctx.recorder.event('neighbor-files', {
          shallowCount: shallowRow?.neighborFilesCount,
          shallowReview: shallowRow?.shallowReview,
          deepCount: deepRow?.neighborFilesCount,
          deepShallowReview: deepRow?.shallowReview,
          failShallowReview: failRow?.shallowReview,
        });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 5 });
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
