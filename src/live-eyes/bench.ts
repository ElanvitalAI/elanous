import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** Synthetic prompts are fixed so successive runs measure the same work. */
export const ORDERS = [
  '오늘 일정을 보여 줘', '내일 일정을 보여 줘', '회의 시간을 알려 줘', '메모를 열어 줘', '새 메모를 만들어 줘',
  '할 일 목록을 보여 줘', '첫 번째 할 일을 읽어 줘', '오후 세 시 알림을 만들어 줘', '오늘 날짜를 알려 줘', '이번 주 요일을 알려 줘',
  '파일 목록을 보여 줘', '최근 문서를 찾아 줘', '새 폴더를 만들어 줘', '검색 창을 열어 줘', '이름으로 정렬해 줘',
  '다음 페이지를 보여 줘', '이전 페이지를 보여 줘', '화면을 아래로 내려 줘', '화면을 위로 올려 줘', '작업을 멈춰 줘',
] as const;
export const PAGE_QUESTIONS = [
  { question: '지금 보이는 도형의 색은 무엇인가요?', answer: '빨강' },
  { question: '지금 보이는 도형의 색은 무엇인가요?', answer: '파랑' },
  { question: '지금 보이는 도형의 색은 무엇인가요?', answer: '노랑' },
  { question: '지금 보이는 도형은 무엇인가요?', answer: '원' },
  { question: '지금 보이는 도형은 무엇인가요?', answer: '사각형' },
  { question: '지금 보이는 도형은 무엇인가요?', answer: '삼각형' },
] as const;
export type Trial =
  | { kind: 'order'; prompt: string; noise: 'quiet' | 'office' | 'street' }
  | { kind: 'page'; prompt: string; answer: string }
  | { kind: 'interrupt'; prompt: string };
export const TRIALS: readonly Trial[] = [
  ...ORDERS.map((prompt, index): Trial => ({ kind: 'order', prompt, noise: (['quiet', 'office', 'street'] as const)[index % 3]! })),
  ...PAGE_QUESTIONS.map(({ question, answer }): Trial => ({ kind: 'page', prompt: question, answer })),
  { kind: 'interrupt', prompt: '멈춰 주세요' },
];

export interface Measurement {
  /** The order or answer observed on the real path; null means nothing was observed. */
  observed: string | null;
  firstAudioMs: number | null;
  silenceMs: number | null;
  usd: number;
}
export interface BenchResult {
  version: 1;
  completed: number;
  total: number;
  correctOrders: number;
  correctPages: number;
  firstAudioMs: number[];
  silenceMs: number[];
  spentUsd: number;
  status: 'complete' | 'limit' | 'service-error';
}
export interface BenchService {
  /** Upper bound reserved before starting each trial, enforced by the service itself. */
  maximumTrialUsd: number;
  run(trial: Trial, maximumUsd: number): Promise<Measurement>;
}
export interface BenchComparison { current: BenchResult; previous: BenchResult | null }

/** Missing observations are rendered as unknown, never as zero milliseconds. */
export function formatBench({ current, previous }: BenchComparison): string {
  const average = (numbers: number[]) => numbers.length ? `${(numbers.reduce((a, b) => a + b, 0) / numbers.length).toFixed(1)} ms (n=${numbers.length})` : 'unknown';
  const row = (label: string, value: (result: BenchResult) => string) => `${label} | ${value(current)} | ${previous ? value(previous) : 'unknown'}`;
  return [
    'Metric | Current | Previous',
    row('Correct orders', result => `${result.correctOrders}/20`),
    row('Correct page answers', result => `${result.correctPages}/6`),
    row('First audio', result => average(result.firstAudioMs)),
    row('Time to silence', result => average(result.silenceMs)),
    row('Completed', result => `${result.completed}/${result.total}`),
    row('Spending upper bound', result => `$${result.spentUsd.toFixed(6)}`),
    row('Status', result => result.status),
  ].join('\n');
}
const validNumber = (value: number): boolean => Number.isFinite(value) && value >= 0;
function readPrevious(path: string): BenchResult | null {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || (value as BenchResult).version !== 1 || !Number.isInteger((value as BenchResult).completed)) throw new Error('Previous benchmark record is invalid');
  return value as BenchResult;
}
function save(path: string, result: BenchResult): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(temporary, JSON.stringify(result), { mode: 0o600 }); renameSync(temporary, path); }
  finally { try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
}

/** A single run reserves the maximum charge before each trial and persists each completed measurement. */
export async function runBench(root: string, limitUsd: number, service: BenchService): Promise<BenchComparison> {
  if (!validNumber(limitUsd) || limitUsd <= 0) throw new Error('A positive spending limit is required');
  if (!validNumber(service.maximumTrialUsd) || service.maximumTrialUsd <= 0) throw new Error('A positive maximum trial charge is required');
  const dir = join(root, 'live-eyes', 'bench');
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'running.lock'), file = join(dir, 'last.json'), progress = join(dir, 'progress.json');
  const fd = openSync(lock, 'wx', 0o600);
  try {
    const previous = readPrevious(file);
    const current: BenchResult = { version: 1, completed: 0, total: TRIALS.length, correctOrders: 0, correctPages: 0, firstAudioMs: [], silenceMs: [], spentUsd: 0, status: 'limit' };
    for (const trial of TRIALS) {
      if (current.spentUsd + service.maximumTrialUsd > limitUsd) break;
      let result: Measurement;
      try { result = await service.run(trial, service.maximumTrialUsd); }
      catch {
        // A failed request may already have incurred the full reserved charge.
        current.spentUsd += service.maximumTrialUsd;
        current.status = 'service-error';
        save(progress, current);
        break;
      }
      if ((result.observed !== null && typeof result.observed !== 'string') || !validNumber(result.usd) || result.usd > service.maximumTrialUsd || (result.firstAudioMs !== null && !validNumber(result.firstAudioMs)) || (result.silenceMs !== null && !validNumber(result.silenceMs))) throw new Error('Invalid service measurement');
      current.spentUsd += result.usd;
      current.completed += 1;
      if (trial.kind === 'order' && result.observed?.normalize('NFC').trim() === trial.prompt.normalize('NFC')) current.correctOrders += 1;
      if (trial.kind === 'page' && result.observed?.normalize('NFC').trim() === trial.answer.normalize('NFC')) current.correctPages += 1;
      if (result.firstAudioMs !== null) current.firstAudioMs.push(result.firstAudioMs);
      if (result.silenceMs !== null) current.silenceMs.push(result.silenceMs);
      save(progress, current);
    }
    if (current.completed === current.total) current.status = 'complete';
    save(file, current);
    return { current, previous };
  } finally { closeSync(fd); unlinkSync(lock); }
}
