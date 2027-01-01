import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { parseCompareQuestion } from '../../../kit/union-spec/compare.js';
import type { PatternPorts } from '../../../kit/union-spec/run.js';
import { registerFleetUnionCompare } from '../../../cli/fleet-union-compare.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const folder = new URL('../../../../docs/evidence/six-ways/asked-what-the-contract-lacks/', import.meta.url);
const items = ['사업주', '직원', '업무', '근무 장소', '시작일', '계약 기간', '근무일', '근무 시간', '급여', '휴일', '급여 지급일'];
const itemForLine = (line: string) => [...items].sort((a, b) => b.length - a.length).find(item => line.startsWith(`${item} `));
const draft = '사업주 별빛상점\n직원 가상인\n업무 재고 정리\n근무 장소 별빛상점 창고\n시작일 2030년 3월 4일\n계약 기간 1년\n근무일 월요일부터 금요일\n근무 시간 오전 9시부터 오후 6시까지, 휴게시간 미합의: 어떻게 정할까요?\n급여 월 250만원\n휴일 미합의: 어떻게 정할까요?\n서명 전 전문가 검토를 받으세요.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-WHAT-THE-CONTRACT-LACKS',
  title: '계약 항목의 누락을 반려하고 두 미합의 사항을 묻는다',
  async run(ctx) {
    const question = parseCompareQuestion(ctx.readProduct('docs/evidence/six-ways/asked-what-the-contract-lacks/question.yaml'));
    const asked = '새 직원 근로 계약서 초안을 써 줘. 꼭 들어가야 할 항목 목록과 하나씩 맞춰서 빠진 게 없게.';
    if (question.question !== asked || question.points.length !== 5 || question.way.spec.topology.pattern !== 'generator-verifier') return simWorldFailure(`expected the contract question, five points and generator-verifier, observed ${JSON.stringify({ question: question.question, points: question.points.length, pattern: question.way.spec.topology.pattern })}`);
    const topology = question.way.spec.topology;
    if (topology.pattern !== 'generator-verifier') return simWorldFailure(`expected generator-verifier, observed ${topology.pattern}`);
    const completeDraft = `${draft}\n급여 지급일 매월 25일`;
    for (const omitted of items) {
    const prompts: { goal?: string; failedChecks?: { evidence: string }[] }[] = [];
    const readings: { draft: string; missing: string[] }[] = [];
    const incompleteDraft = completeDraft.split('\n').filter(line => itemForLine(line) !== omitted).join('\n');
    const launch: PatternPorts['launch'] = async ({ task }) => {
      if (task.taskId === 'reading-check') {
        const reader = JSON.parse(task.prompt.slice(0, task.prompt.lastIndexOf('}') + 1));
        const missing = items.filter(item => !reader.draft.split('\n').some((line: string) => itemForLine(line) === item));
        readings.push({ draft: reader.draft, missing });
        return { ok: true, output: JSON.stringify({ checks: topology.verify.checks.map((check, index) => ({
          check, status: index === 0 && missing.length ? 'failed' : 'passed',
          quote: index === 0 && missing.length ? missing.join(', ') : '사업주 별빛상점',
        })) }) };
      }
      if (task.taskId === 'compare-alone') return { ok: true, output: draft, ran: { on: 'test', body: ['fake-subscription'] } };
      const prompt = JSON.parse(task.prompt);
      if (prompt.protocol === 'Return the result as text.') {
        prompts.push(prompt);
        return { ok: true, output: prompts.length === 1 ? incompleteDraft : completeDraft, ran: { on: 'test', body: ['fake-subscription'] } };
      }
      return { ok: true, output: JSON.stringify({ pass: true }), ran: { on: 'test', body: ['fake-subscription'] } };
    };
    let simulated: any;
    const dir = mkdtempSync(join(ctx.universeRoot, 'contract-compare-'));
    try {
      const file = join(dir, 'question.yaml');
      writeFileSync(file, ctx.readProduct('docs/evidence/six-ways/asked-what-the-contract-lacks/question.yaml'));
      const program = new Command();
      registerFleetUnionCompare(program.command('union'), row => { simulated = row; }, {
        now: () => 0, random: () => 0.5,
        async reserve() { return { launch, release() {}, async judge() { return JSON.stringify([question.points.map(() => ({ status: 'not found' })), question.points.map(() => ({ status: 'not found' }))]); } }; },
      });
      await program.parseAsync(['union', 'compare', '--question', file], { from: 'user' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const answer = simulated?.way?.answer;
    const observed = { status: simulated?.status, end: simulated?.way?.status, attempts: prompts.length, feedback: prompts[1]?.failedChecks, readings, answer };
    if (simulated?.status !== 'measured' || simulated?.way?.status !== 'done' || prompts.length !== 2 || !prompts[0]?.goal?.includes(asked) || readings.length !== 2 || readings[0]?.draft !== incompleteDraft || readings[0]?.missing.join(', ') !== omitted || readings[1]?.draft !== completeDraft || readings[1]?.missing.length !== 0 || !prompts[1]?.failedChecks?.some(f => f.evidence.includes(omitted)) || answer !== completeDraft || !answer?.includes('휴일 미합의: 어떻게 정할까요?') || !answer?.includes('휴게시간 미합의: 어떻게 정할까요?')) return simWorldFailure(`expected ${omitted} missing, feedback to writer and complete corrected draft, observed ${JSON.stringify(observed)}`);
    ctx.recorder.event('contract-check', { seed: ctx.seed, missing: omitted, attempts: prompts.length });
    }
    const path = fileURLToPath(new URL('result.json', folder));
    if (!existsSync(path)) return simWorldFailure('expected a real measured subscription comparison with five judged points per side, observed result.json missing');
    const row = JSON.parse(readFileSync(path, 'utf8'));
    const validSide = (side: any) => side?.status === 'done' && Array.isArray(side.pointJudgments) && side.pointJudgments.length === 5 && Array.isArray(side.falseClaims) && typeof side.minutes === 'number' && typeof side.turns === 'number' && side.turns > 0 && Array.isArray(side.subscriptions) && side.subscriptions.length > 0;
    if (row.schema !== 'six-ways-compare@1' || row.status !== 'measured' || !validSide(row.way) || !validSide(row.alone) || !row.verdict?.result) return simWorldFailure(`expected a real measured subscription comparison with five judged points per side, observed ${JSON.stringify(row)}`);
    return { ok: true };
  },
}];
