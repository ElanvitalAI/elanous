import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { stringify } from 'yaml';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { subscriptionPorts, type SubscriptionDeps } from '../../../cli/fleet-union-compare.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { LLMMessage, LLMOpts } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

const point = 'The vessel can hold precisely three marbles';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-COMPARED-WITH-ONE-ALONE', title: 'A question played both ways and judged blind', async run(ctx) {
    const file = join(ctx.universeRoot, 'question.yaml');
    writeFileSync(file, stringify({ question: 'How many marbles fit?', facts: 'The vessel has a capacity of 3 marbles.', points: [point], way: {
      apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'trial' }, spec: { goal: 'Reason about the question.', bodies: { reader: { needs: { verbs: ['research'] } } },
        topology: { pattern: 'sequential', stages: [{ name: 'reason', body: 'reader' }] }, budgets: { wall: '1m', gbHours: 1, members: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 } } } }));
    const play = async (mode: 'whole' | 'gone' | 'failure') => {
      const prompts: string[] = []; let judgePrompt = '', releases = 0, time = 0, row: any;
      const compare: ComparePorts = { now: () => time, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => mode === 'gone' ? null : ({
        release() { releases++; },
        async launch(request) { prompts.push(JSON.stringify(request)); time += 1200; return { ok: !(mode === 'failure' && request.task.taskId === 'compare-alone'), output: 'It holds 3 marbles.', ran: { on: 'test', body: ['subscription-test'] } }; },
        async judge(prompt) { judgePrompt = prompt; return JSON.stringify([[{ status: 'found', quote: 'It holds 3 marbles.' }], [{ status: 'found', quote: 'It holds 3 marbles.' }]]); },
      }) };
      const fleet = new Command('fleet');
      registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
      await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
      return { row, prompts, judgePrompt, releases };
    };
    const whole = await play('whole');
    assert.equal(whole.row?.schema, 'six-ways-compare@1', `expected comparison row, observed ${JSON.stringify(whole.row)}`);
    for (const side of ['way', 'alone']) {
      const result = whole.row[side];
      assert.equal(result.status, 'done', `expected ${side} done, observed ${JSON.stringify(result)}`);
      assert.deepEqual([result.pointsFound, result.pointsOf, result.falseClaims], [1, 1, []], `expected judged ${side}, observed ${JSON.stringify(result)}`);
      assert.ok(result.minutes > 0 && result.waitingMinutes === 'not known' && result.turns > 0 && result.subscriptions.includes('subscription-test') && result.tokens === 'not known', `expected honest metrics for ${side}, observed ${JSON.stringify(result)}`);
    }
    assert.equal(whole.row.verdict?.result, 'equal', `expected equal, observed ${JSON.stringify(whole.row.verdict)}`);
    assert.ok(whole.prompts.length >= 2 && whole.prompts.every(p => !p.includes(point)), `expected rubric absent from every member prompt, observed ${JSON.stringify(whole.prompts)}`);
    assert.ok(whole.judgePrompt.includes(point) && !whole.judgePrompt.includes('compare-alone') && !whole.judgePrompt.includes('subscription-test'), `expected blind judge with rubric, observed ${whole.judgePrompt}`);
    const failure = await play('failure');
    assert.equal(failure.row.status, 'unfinished', `expected unfinished, observed ${JSON.stringify(failure.row)}`);
    assert.equal(failure.row.verdict, null, `expected no winner, observed ${JSON.stringify(failure.row.verdict)}`);
    assert.equal(failure.judgePrompt, '', `expected no judge for unfinished run, observed ${failure.judgePrompt}`);
    const gone = await play('gone');
    assert.equal(gone.row.status, 'not measured', `expected not measured, observed ${JSON.stringify(gone.row)}`);
    assert.equal(gone.prompts.length, 0, `expected no launches, observed ${JSON.stringify(gone.prompts)}`);
    assert.equal(gone.judgePrompt, '', `expected no judge, observed ${gone.judgePrompt}`);
    assert.deepEqual([whole.releases, failure.releases, gone.releases], [1, 1, 0], `expected reservation releases, observed ${[whole.releases, failure.releases, gone.releases]}`);
    // The road that is used live: which login it takes, that it asks for that one by name, and that an unknown waiting time does not stop the verdict.
    type Stream = NonNullable<Awaited<ReturnType<SubscriptionDeps['stream']>>>;
    type Account = Awaited<ReturnType<SubscriptionDeps['accounts']>>[number];
    const login = (name: string, more: Partial<Account> = {}): Account => ({ name, usedPercent: undefined, reached: undefined, unhealthy: false, capPercent: 95, mayPay: false, ...more }) as Account;
    const real = async (accounts: Account[], credits: Record<string, unknown>, spoil = '') => {
      const asked: { by: string; only: unknown; named: unknown; prompt: string }[] = []; let row: any;
      const deps: SubscriptionDeps = { accounts: async () => accounts, declared: async name => name in credits ? { credits: credits[name], capPercent: 95 } : undefined,
        credential: async name => ({ provider: 'openai-codex', authMode: 'chatgpt', tokens: { accessToken: name } }) as never,
        stream: async () => async function* (messages: LLMMessage[] & Parameters<Stream>[0], opts?: LLMOpts & Parameters<Stream>[1]) {
          const who = await opts!.subscriptionCredential!(), prompt = String(messages[0]!.content), judge = prompt.includes(point);
          opts!.onResolvedAccount!(spoil || who!.account); asked.push({ by: who!.state.tokens.accessToken, only: opts!.subscriptionOnly, named: opts!.requireNamedSubscription, prompt });
          // The judge, blind, finds the point in both and one false claim in the answer that has it.
          const data = judge ? JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)) : null;
          const graded = judge ? { points: data.answers.map(() => [{ status: 'found', quote: 'It holds 3 marbles.' }]), falseClaims: data.answers.map((text: string) => text.includes('It is made of gold.') ? [{ sentence: 'It is made of gold.', reason: 'no fact says so' }] : []) } : null;
          yield { type: 'text', delta: judge ? `\`\`\`json\n${JSON.stringify(graded)}\n\`\`\`` : asked.length === 1 || prompt.includes('findings') ? 'It holds 3 marbles.' : 'It holds 3 marbles. It is made of gold.' };
          yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } } as never;
        } as never };
      const fleet = new Command('fleet'); rmSync(`${file}.six-ways-compare.jsonl`, { force: true });
      registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: { ...subscriptionPorts(deps), random: () => ctx.seed % 2 ? 0.1 : 0.9 } });
      await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
      assert.deepEqual(readFileSync(`${file}.six-ways-compare.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l)), [row], 'the row is not in the file');
      return { row, asked };
    };
    const lived = await real([login('default'), login('paid', { mayPay: true }), login('pays-by-policy', { usedPercent: 1 }), login('full', { usedPercent: 96 }), login('unknown'), login('free', { usedPercent: 20 })], { default: false, paid: false, 'pays-by-policy': true, full: false, unknown: false, free: false });
    assert.deepEqual([lived.row.status, lived.row.way?.waitingMinutes, lived.row.alone?.waitingMinutes, lived.row.verdict?.result], ['measured', 'not known', 'not known', 'better'], JSON.stringify(lived.row));
    assert.deepEqual([lived.row.alone.falseClaims.length, lived.row.alone.tokens, lived.row.way.subscriptions], [1, 15, ['openai-codex:free']], JSON.stringify(lived.row));
    assert.ok(lived.asked.length >= 3 && lived.asked.every(a => a.by === (a.prompt.includes(point) ? 'unknown' : 'free') && a.only === true && a.named === true), JSON.stringify(lived.asked));
    assert.deepEqual([lived.asked.filter(a => a.prompt.includes(point)).length], [2], 'only the judge may see the points, in two orders');
    const none = await real([login('default', { usedPercent: 1 }), login('paid', { mayPay: true })], { default: false, paid: false });
    assert.deepEqual([none.row.status, none.asked.length], ['not measured', 0], JSON.stringify(none.row));
    const swapped = await real([login('free')], { free: false }, 'other');
    assert.deepEqual([swapped.row.status, swapped.row.verdict, swapped.asked.length], ['unfinished', null, 0], JSON.stringify(swapped.row));
    // Check the two recorded compiler diagnostics, not the unrelated errors caused by noResolve.
    // This focused diagnostic probe is not a substitute for the full project type check.
    const source = fileURLToPath(import.meta.url);
    const compiler = resolve(source, '../../../../../node_modules/.bin/tsc');
    const checked = spawnSync(compiler, ['--noEmit', '--noResolve', '--noImplicitAny', '--skipLibCheck', '--target', 'esnext', '--module', 'esnext', '--moduleResolution', 'bundler', source], { encoding: 'utf8', timeout: 30_000 });
    assert.ifError(checked.error);
    assert.equal(checked.status, 2, `expected focused diagnostics, observed ${checked.status}: ${checked.stderr}`);
    assert.match(checked.stdout, /error TS2307:/, 'expected unresolved imports from the focused noResolve probe');
    const messagesError = checked.stdout.split('\n').find(line => line.includes("error TS7006: Parameter 'messages' implicitly has an 'any' type."));
    const optsError = checked.stdout.split('\n').find(line => line.includes("error TS7006: Parameter 'opts' implicitly has an 'any' type."));
    assert.equal(messagesError, undefined, messagesError);
    assert.equal(optsError, undefined, optsError);
    ctx.recorder.event('compare-type-diagnostics', { scope: 'noResolve; other import diagnostics expected', messages: 'no TS7006', opts: 'no TS7006' });
    ctx.recorder.event('compare', { seed: ctx.seed, status: whole.row.status, noSubscription: gone.row.status });
    return { ok: true as const };
  },
}];
