import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simCli } from '../../in-process-cli.js';
import { spawnElanous, spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { once } from 'node:events';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { listRuns, openRun } from '../../../kit/union-spec/run-book.js';

const documentScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-KEPT-AND-OPENED-AGAIN', title: 'Union runs survive interruption',
  async run(ctx) {
    const document = `apiVersion: elanous/v1\nkind: Union\nmetadata: { name: shared-door }\nspec:\n  goal: deliver the parcel\n  bodies: { maker: { needs: { verbs: [make] } } }\n  topology: { pattern: sequential, stages: [{ name: make, body: maker }] }\n  budgets: { wall: 1m, gbHours: 1, members: 1, pace: { maxShare: 1 } }\n  failure: { retry: 0, ladderUp: 0 }`;
    await runUnionDocument(document, { now: Date.now, record() {}, async launch() { return { ok: true, output: 'parcel delivered' }; } }, ctx.universeRoot);
    const dir = join(ctx.universeRoot, 'union-runs');
    const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')) : [];
    const saved = files.length === 1 ? JSON.parse(readFileSync(join(dir, files[0]!), 'utf8')) : null;
    const observed = [saved?.spec?.spec?.goal, saved?.status, saved?.record?.attempts?.[0]?.words];
    const expected = ['deliver the parcel', 'done', 'parcel delivered'];
    if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure(`Partial persistence: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    const debate = `apiVersion: elanous/v1\nkind: Union\nmetadata: { name: debate }\nspec:\n  goal: explain the failure\n  bodies: { maker: { needs: { verbs: [make] } }, checker: { needs: { verbs: [verify] } } }\n  topology: { pattern: group-chat, members: [{ name: a, body: maker }, { name: b, body: checker }], chair: a, maxTurns: 6, decide: evidence }`;
    const answers = [
      { answer: 'first view', newFacts: ['fact one'] },
      { answer: 'second view', newFacts: ['fact two'] },
      { answer: 'final view', newFacts: [], decision: { choice: 'answer A', evidence: 'evidence A', openDoubt: 'test B remains' } },
    ];
    let turn = 0;
    await runUnionDocument(debate, { now: Date.now, record() {}, async launch() { return { ok: true, output: JSON.stringify(answers[turn++]) }; } }, ctx.universeRoot);
    const invoke = (args: string[], root = ctx.universeRoot) => simCli(args, { mode: 'spawn', allowPaths: [['fleet', 'union', 'runs'], ['fleet', 'union', 'show']], stateRoot: root, configRoot: root, timeoutMs: 120000 });
    const listing = await invoke(['fleet', 'union', 'runs']);
    if (listing.exitCode !== 0) return simWorldFailure(`C1 list: expected exit 0, observed ${listing.exitCode}: ${listing.stderr}`);
    const list = JSON.parse(listing.stdout) as { runs: { id: string; spec: { spec: { goal: string } } }[] };
    const id = list.runs.find(row => row.spec.spec.goal === 'explain the failure')?.id;
    if (!id) return simWorldFailure(`C1 list: expected debate, observed ${listing.stdout}`);
    const opened = await invoke(['fleet', 'union', 'show', id]);
    if (opened.exitCode !== 0) return simWorldFailure(`C1 open: expected exit 0, observed ${opened.exitCode}: ${opened.stderr}`);
    const run = JSON.parse(opened.stdout).run;
    const got = [run.spec.spec.goal, ...run.record.attempts.map((a: { words: string }) => JSON.parse(a.words).answer), run.record.debate.decision.choice, run.record.debate.decision.openDoubt];
    const want = ['explain the failure', 'first view', 'second view', 'final view', 'answer A', 'test B remains'];
    if (JSON.stringify(got) !== JSON.stringify(want)) return simWorldFailure(`C1 open: expected ${JSON.stringify(want)}, observed ${JSON.stringify(got)}`);
    const other = await invoke(['fleet', 'union', 'show', id], join(ctx.universeRoot, 'other-profile'));
    if (other.exitCode === 0) return simWorldFailure(`C1 isolation: expected refusal, observed ${other.stdout}`);
    return { ok: true };
  },
}];

const id = 'SIX-WAYS-KEPT-AND-OPENED-AGAIN';
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOAL-LAND-REPAIR-62849-PROOF', title: 'A saved document run can be reopened', run: documentScenarios[0]!.run }, { id, title: 'A run survives and can be repeated', async run(ctx) {
  const documentRoot = join(ctx.universeRoot, 'document-proof');
  mkdirSync(documentRoot, { recursive: true });
  const documentResult = await documentScenarios[0]!.run({ ...ctx, universeRoot: documentRoot });
  if (!documentResult.ok) return documentResult;
  const old = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
  try {
    const root = effectiveInstanceRoot();
    const cli = (...args: string[]): unknown => {
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: ctx.universeRoot, NODE_ENV: 'test' };
      delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
      const output = spawnElanousSync([`--test=${root}`, 'fleet', 'union', ...args], { stateDir: root, env, encoding: 'utf8', timeout: 30_000 });
      if (output.error || output.status !== 0) throw new Error(`fleet union ${args[0]} failed: ${output.error?.message ?? output.stderr}`);
      const value = JSON.parse(output.stdout.toString());
      return args[0] === 'show' ? value.run : args[0] === 'runs' ? value.runs : value;
    };
    const context = { surface: 'chat', agentDepth: 0, agentCwd: ctx.universeRoot } as const;
    let calls = 0;
    const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
    const outside = { launch: async () => ({ ok: true, output: ++calls % 2 ? JSON.stringify({ answer: `first ${secret}`, newFacts: ['evidence one'], decision: { choice: 'choose second', evidence: 'evidence', openDoubt: 'unresolved doubt' } }) : JSON.stringify({ answer: 'second', newFacts: ['evidence two'] }) }) } as any;
    const result = await dispatchWorkTogether({ way: 'group-chat', question: 'Which way?', sides: ['first', 'second'], why: 'person-chose' }, context, outside);
    const runs = await dispatchWorkTogether({ runs: true, why: 'person-chose' }, context);
    const first = listRuns(root)[0];
    if (!result.ok || !first) return simWorldFailure(`Expected a saved completed run; observed ${JSON.stringify({ result, runs })}`);
    const foreignEnv: NodeJS.ProcessEnv = { ...process.env, HOME: ctx.universeRoot, NODE_ENV: 'test' };
    delete foreignEnv.ELANOUS_CAPSULE_PROD_DISPATCH;
    const foreign = spawnElanousSync([`--test=${join(ctx.universeRoot, 'other-profile')}`, 'fleet', 'union', 'show', first.id], { stateDir: join(ctx.universeRoot, 'other-profile'), env: foreignEnv, encoding: 'utf8', timeout: 30_000 });
    if (foreign.error || foreign.status !== 1 || !foreign.stderr.includes('ENOENT')) return simWorldFailure('Expected CLI show to refuse another profile');
    const fromCli = cli('show', first.id) as ReturnType<typeof openRun>;
    if (fromCli.question !== 'Which way?' || fromCli.status !== 'done' || !fromCli.members.some(m => m.words.includes('evidence one')) || !fromCli.members.some(m => m.words.includes('evidence two'))) return simWorldFailure('Expected CLI show to reopen the question and both members');
    const cliFinal = fromCli.final as { answer?: string; open?: string[] } | undefined;
    if (cliFinal?.answer !== 'choose second' || !cliFinal.open?.includes("The losing side's doubt: unresolved doubt")) return simWorldFailure('Expected CLI show to reopen the answer and open doubt');
    const shown = await dispatchWorkTogether({ show: first.id, why: 'person-chose' }, context);
    if (!shown.ok || !('run' in shown) || !shown.run || shown.run.question !== 'Which way?' || shown.run.status !== 'done') return simWorldFailure('Expected show to reopen the completed question');
    if (!shown.run.members.some(member => member.words.includes('evidence one')) || !shown.run.members.some(member => member.words.includes('evidence two'))) return simWorldFailure('Expected show to reopen both members’ words');
    const reopenedFinal = shown.run.final as { answer?: string; open?: string[] } | undefined;
    if (reopenedFinal?.answer !== 'choose second' || !reopenedFinal.open?.includes("The losing side's doubt: unresolved doubt")) return simWorldFailure('Expected show to reopen the answer and open doubt');
    const before = readFileSync(join(root, 'union-runs', `${first.id}.json`), 'utf8');
    const saved = openRun(root, first.id);
    if (saved.question !== 'Which way?' || saved.status !== 'done') return simWorldFailure('Expected the completed question to be saved');
    if (!saved.members.some(member => member.words.includes('evidence one')) || !saved.members.some(member => member.words.includes('evidence two'))) return simWorldFailure('Expected both members’ words to be saved');
    const final = saved.final as { answer?: string; open?: string[] } | undefined;
    if (final?.answer !== 'choose second') return simWorldFailure('Expected the saved decision to choose second');
    if (!final.open?.includes("The losing side's doubt: unresolved doubt")) return simWorldFailure('Expected the saved open doubt');
    if (before.includes(secret)) return simWorldFailure('Expected the key to be absent from the saved file');
    const preload = join(ctx.universeRoot, 'fake-union-members.ts');
    writeFileSync(preload, `
      import { mock } from 'bun:test';
      let calls = 0;
      mock.module(${JSON.stringify(join(import.meta.dir, '../../../worker/local-member.ts'))}, () => ({
        runLocalMember: async () => {
          if (process.env.SIM_INTERRUPT && ++calls === 2) { console.log('READY'); return new Promise(() => setInterval(() => {}, 1000)); }
          return { ok: true, output: JSON.stringify({ answer: process.env.SIM_INTERRUPT ? 'words before interruption' : 'second', newFacts: ['evidence two'], decision: { choice: 'choose second', evidence: 'evidence', openDoubt: 'unresolved doubt' } }) };
        },
      }));
      mock.module(${JSON.stringify(join(import.meta.dir, '../../../kit/grid/job-live.ts'))}, () => ({
        liveMemberGrid: (_root, _cwd, here) => ({ now: Date.now, base: () => ({ no: 'simulation' }), rules: { place_min: 1, minutes: 1, round_sec: 1, here: 1, captains: 1, places: 1 }, bodies: ['subagent'], never: [], carry: () => { throw new Error('Unexpected grid carry'); }, here }),
      }));
    `);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: ctx.universeRoot, NODE_ENV: 'test', BUN_OPTIONS: `--preload ${preload}` };
    delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
    const repeat = spawnElanousSync([`--test=${root}`, 'fleet', 'union', 'again', first.id, '--question', 'Which way with rain?'], { stateDir: root, env, encoding: 'utf8', timeout: 30_000 });
    if (repeat.error || repeat.status !== 0) return simWorldFailure(`Expected CLI again to finish; observed ${repeat.error?.message ?? repeat.stderr}`);
    const next = listRuns(root).find(r => r.again === first.id);
    if (!next || next.status !== 'done' || next.question !== 'Which way with rain?' || before !== readFileSync(join(root, 'union-runs', `${first.id}.json`), 'utf8')) return simWorldFailure(`Expected a new linked run without changing the old one; observed ${JSON.stringify(next)}`);
    const child = spawnElanous([`--test=${root}`, 'fleet', 'union', 'again', first.id, '--question', 'Interrupted?'], { stateDir: root, env: { ...env, SIM_INTERRUPT: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const stdout = child.stdout;
      if (!stdout) throw new Error('interrupted child stdout was not piped');
      await Promise.race([
        (async () => { for await (const chunk of stdout) if (String(chunk).includes('READY')) return; throw new Error('interrupted child ended before its second member'); })(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('interrupted child did not reach its second member')), 15_000); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      child.kill('SIGKILL');
      await closed;
    }
    const broken = listRuns(root).find(r => r.question === 'Interrupted?');
    if (!broken || broken.status !== 'broken off' || !JSON.stringify(broken.members).includes('words before interruption')) return simWorldFailure(`Expected broken off with earlier words; observed ${JSON.stringify(broken)}`);
    const listed = cli('runs') as ReturnType<typeof listRuns>;
    if (!listed.some(run => run.id === broken.id && run.status === 'broken off' && run.members.some(member => member.words.includes('words before interruption')))) return simWorldFailure('Expected CLI runs to list the broken off run with its earlier words');
    ctx.recorder.event(id, { first: saved.id, again: next.id, broken: broken.id });
    return { ok: true };
  } finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; }
} }];
