import { test, expect, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { Command } from 'commander';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { resetUserConfig } from '../user-config.js';
import { renderCardText } from '../decisions/decision-cards.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { fileLeaseStore, serializeLease } from '../hq/lease.js';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { HqDeps } from '../hq/hq.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPendingQuestion, writePendingQuestion } from '../ask-user-question/pending-questions.js';
import { HUMAN_DECIDE_REFUSED, isHumanTerminal, registerDecisionsCommands } from './decisions-cli.js';
import { openMsgStore } from '../msg/msg-store.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const root = () => mkdtempSync(join(tmpdir(), 'decisions-cli-'));
const emptyGitRepo = (path: string) => {
  mkdirSync(path, { recursive: true });
  const result = spawnSync('git', ['init', '-q'], { cwd: path, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return path;
};
const judgmentArgs = ['--pending-question', '근거: 시험 자료\n무엇이 바뀌나: 선택한 경로가 적용됨\n기본값 시 결과: 현재 경로 유지'] as const;
const withJudgment = (args: string[]) => args[0] === 'raise' && !args.includes('--pending-question') ? [...args, ...judgmentArgs] : args;

test('seat-loop CLI raise retains full judgment material, Q/A and recommendation and refuses unjustified omission', () => {
  const stateDir = root();
  const lines: string[] = [];
  const program = new Command();
  registerDecisionsCommands(program, { humanTerminal: () => true, stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: line => lines.push(line) });
  const run = (...args: string[]) => { lines.length = 0; program.parse(['decisions', ...withJudgment(args)], { from: 'user' }); return lines[0]!; };
  const base = ['raise', '--agent', 'seat-loop', '--title', '반복 정지', '--category', 'other', '--s', '칸 반복', '--c', '착지 없음',
    '--q', '계속할까?', '--a', '멈춘다', '--pending-question', '무엇: 칸 반복\n근거: 원장\n무엇이 바뀌나: 선택한 경로가 적용됨\n기본값 시 결과: 멈춘 상태 유지\n지금까지: 3회\n지금 상태 재측: yellow\n그냥 두면: 중복',
    '--option', 'a=재개:재시도', '--option', 'b=정지:중단', '--json'];
  try {
    expect(() => run(...base, '--skip-recommend', '모르겠다')).toThrow('seat-loop recommendation may only be skipped');
    expect(() => run(...base.filter(x => !['--q', '계속할까?'].includes(x)), '--recommend', 'b', '--why', '중복 방지')).toThrow('seat-loop cards require');
    const entry = JSON.parse(run(...base, '--recommend', 'b', '--why', '중복 방지'));
    expect(entry.scqa).toMatchObject({ q: '계속할까?', a: '멈춘다' });
    expect(entry.recommendation).toEqual({ option: 'b', why: '중복 방지' });
    expect(run('show', entry.id)).toContain('판단 재료:\n무엇: 칸 반복');
    expect(() => run(...base.map(x => x === 'other' ? 'publish' : x), '--skip-recommend', '홍보 메시지')).toThrow('seat-loop recommendation may only be skipped');
    expect(() => run(...base.map(x => x === 'other' ? 'irreversible' : x), '--skip-recommend', 'DB 삭제 복구 불가')).toThrow('seat-loop recommendation may only be skipped');
    for (const [category, reason] of [['money', '결제는 사람 승인 필요'], ['security', '보안 자격 변경은 사람 승인 필요'],
      ['publish', '되돌릴 수 없는 공개는 사람 승인 필요'], ['irreversible', '공개 철회 불가']] as const) {
      const exceptional = JSON.parse(run(...base.map(x => x === 'other' ? category : x), '--skip-recommend', reason));
      expect(exceptional.recommendation).toEqual({ skipped: true, reason });
    }
    const sameQuestion = JSON.parse(run(...base.map(x => x === '착지 없음' ? '계속할까?' : x), '--recommend', 'b', '--why', '중복 방지'));
    expect(sameQuestion.scqa).toMatchObject({ c: '계속할까?', q: '계속할까?', a: '멈춘다' });
    expect(() => run(...base.map(x => x === '착지 없음' ? '계속할까?' : x).map(x => x === 'seat-loop' ? 'codex' : x),
      '--recommend', 'b', '--why', '중복 방지')).toThrow('SCQA Q repeats C');
  } finally { rmSync(stateDir, { recursive: true, force: true }); }
});

test('CLI records delegated decisions and the owner reads overnight seat report without cards', () => {
  const stateDir = root();
  const lines: string[] = [];
  const program = new Command();
  registerDecisionsCommands(program, { humanTerminal: () => true, stateDir, now: () => new Date('2026-10-04T23:00:00Z'), resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: line => lines.push(line) });
  const run = (...args: string[]) => { lines.length = 0; program.parse(['decisions', ...withJudgment(args)], { from: 'user' }); return lines[0]!; };
  const { ELANOUS_TRACK, ELANOUS_SEAT } = process.env;
  try {
    process.env.ELANOUS_TRACK = 'TC';
    process.env.ELANOUS_SEAT = 'OP';
    const claimOP = (...flags: string[]) => run('record-seat', '--seat', 'OP', '--title', '사칭', '--decision', '승인', '--delegation', '운영 위임', ...flags);
    expect(claimOP).toThrow('--seat must match caller');
    delete process.env.ELANOUS_TRACK;
    process.env.ELANOUS_SEAT = 'UX';
    expect(() => claimOP('--hq-override')).toThrow('--seat must match caller');
    expect(new DecisionLedger({ stateDir }).seatReport()).toEqual([]);

    delete process.env.ELANOUS_SEAT;
    process.env.ELANOUS_TRACK = 'OP';
    const first = JSON.parse(run('record-seat', '--seat', 'OP', '--title', '예산 막힘', '--decision', '크레딧으로 풀기',
      '--delegation', '운영 위임', '--ref', 'coord#1', '--json'));
    delete process.env.ELANOUS_TRACK;
    process.env.ELANOUS_SEAT = 'UX';
    const second = JSON.parse(run('record-seat', '--seat', 'UX', '--title', '담당표', '--decision', '담당표 적용',
      '--delegation', 'UX 위임', '--at', '2026-10-04T22:00:00Z', '--json'));
    expect(first.reporting).toBe('posthoc');
    expect(first.recordedAt).toBe('2026-10-04T23:00:00.000Z');
    expect(first).not.toHaveProperty('decidedAt');
    expect(first).not.toHaveProperty('versionAtDecision');
    expect(second.seat).toBe('UX');
    expect(second.recordedAt).toBe('2026-10-04T23:00:00.000Z');
    expect(second.decidedAt).toBe('2026-10-04T22:00:00.000Z');
    expect(run('seat-report', '--since', '2026-10-04T21:00:00Z')).toContain('결정: 시각 미상 · 기록:');
    expect(run('seat-report', '--since', '2026-10-04T21:00:00Z')).toContain('OP 결정 · 사후 보고');
    expect(run('seat-report', '--since', '2026-10-04T21:00:00Z')).toContain('결정: 2026-10-05 07:00:00 KST · 기록: 2026-10-05 08:00:00 KST · UX 결정 · 사후 보고');
    expect(JSON.parse(run('seat-report', '--since', '2026-10-04T21:00:00Z', '--seat', 'OP', '--json'))).toEqual([first]);
    expect(JSON.parse(run('seat-report', '--since', '2026-10-04T21:00:00Z', '--seat', 'UX', '--json'))).toEqual([second]);
    expect(run('seat-report', '--since', '2026-10-04T22:30:00Z')).toContain('UX 결정 · 사후 보고');
    expect(run('seat-report', '--since', '2026-10-05T00:00:00Z')).toBe('자리 결정 0건');
    expect(JSON.parse(run('list', '--status', 'all', '--json'))).toEqual([]);
    expect(() => run('show', first.id)).toThrow('decision not found');
    process.env.ELANOUS_SEAT = 'XX';
    expect(() => run('record-seat', '--seat', 'XX', '--title', 'bad', '--decision', 'bad', '--delegation', 'bad')).toThrow('invalid seat');
    process.env.ELANOUS_SEAT = 'OP';
    expect(() => run('record-seat', '--seat', 'OP', '--title', '예산 막힘', '--decision', '크레딧으로 풀기', '--delegation', '운영 위임', '--ref', 'coord#1')).toThrow('source already recorded');
    expect(new DecisionLedger({ stateDir }).seatReport()).toHaveLength(2);
  } finally {
    if (ELANOUS_TRACK === undefined) delete process.env.ELANOUS_TRACK;
    else process.env.ELANOUS_TRACK = ELANOUS_TRACK;
    if (ELANOUS_SEAT === undefined) delete process.env.ELANOUS_SEAT;
    else process.env.ELANOUS_SEAT = ELANOUS_SEAT;
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('CLI cross-check, shadow warning, strict config and alternative validation', async () => {
  const stateDir = root();
  const lines: string[] = [];
  const errors: string[] = [];
  const oldError = console.error;
  console.error = (line: string) => { errors.push(line); };
  setElanousConfigDir(stateDir);
  const program = new Command();
  registerDecisionsCommands(program, { humanTerminal: () => true, stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: line => lines.push(line) });
  expect(program.commands.find(command => command.name() === 'decisions')!.commands.find(command => command.name() === 'raise')!
    .options.find(option => option.long === '--no-xcheck')!.negate).toBe(false);
  const flags = ['raise', '--agent', 'OP', '--title', '피치', '--category', 'scope', '--s', '상황', '--c', '문제', '--q', '질문', '--a', '제안', ...judgmentArgs,
    '--option', 'a=승인:배포', '--option', 'b=보류:일정 지연', '--recommend', 'a', '--why', '근거', '--tier', 'delegated', '--json'];
  const run = (...args: string[]) => { lines.length = 0; program.parse(['decisions', ...withJudgment(args)], { from: 'user' }); return lines[0]; };
  try {
    writeFileSync(join(stateDir, 'config.json'), JSON.stringify({ decisions: { requireCrossCheck: false } }));
    resetUserConfig();
    const checked = JSON.parse(run(...flags, '--xcheck', 'TC:키 경로 영향 없음', '--alternative', 'b', '--dissent', 'UX: 화면 문구 미정')!);
    expect(checked).toMatchObject({ alternative: 'b', dissent: 'UX: 화면 문구 미정', crossCheck: [{ seat: 'TC', note: '키 경로 영향 없음' }] });
    expect(checked.crossCheck[0].at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(errors).toEqual([]);
    expect(renderCardText(new DecisionLedger({ stateDir }).show(checked.id))).toContain('교차 확인: TC ✓ 키 경로 영향 없음');
    const missing = JSON.parse(run(...flags)!);
    expect(missing.crossCheckSkipped).toBe('missing');
    expect(errors).toEqual(['교차 확인 없음 — --xcheck SEAT:메모 또는 --no-xcheck 이유']);
    expect(renderCardText(new DecisionLedger({ stateDir }).show(missing.id))).toContain('교차 확인 없음(missing)');
    const explicit = JSON.parse(run(...flags, '--no-xcheck', '자리 루프 · 이웃 교환은 DEC-XCHECK ②')!);
    expect(explicit.crossCheckSkipped).toContain('자리 루프');
    expect(errors).toHaveLength(1);
    writeFileSync(join(stateDir, 'config.json'), JSON.stringify({ decisions: { requireCrossCheck: true } }));
    resetUserConfig();
    expect(() => run(...flags)).toThrow('교차 확인 없음');
    expect(() => run(...flags, '--alternative', 'a', '--xcheck', 'TC:확인')).toThrow('alternative must differ');
    expect(() => run(...flags, '--xcheck', 'TC:확인', '--no-xcheck', '생략')).toThrow('choose --xcheck or --no-xcheck');
    const multiple = JSON.parse(run(...flags, '--xcheck', 'TC:키 확인', '--xcheck', 'UX:문구 확인')!);
    expect(multiple.crossCheck.map((check: { seat: string }) => check.seat)).toEqual(['TC', 'UX']);
    const strictChild = await simCli([`--test=${stateDir}`, 'decisions', ...flags], {
      allowPaths: [['decisions']], cwd: join(import.meta.dir, '..', '..'),
    });
    expect(strictChild.exitCode).toBe(1);
    expect(strictChild.stderr).toContain('교차 확인 없음 — --xcheck SEAT:메모 또는 --no-xcheck 이유');
    expect(() => run(...flags, '--alternative', 'z', '--xcheck', 'TC:확인')).toThrow('alternative option not found');
    expect(JSON.parse(run(...flags, '--no-xcheck', '근거 부족')!).crossCheckSkipped).toBe('근거 부족');
    expect(readFileSync(join(stateDir, 'decisions', 'decisions.jsonl'), 'utf8').trim().split('\n')).toHaveLength(5);
  } finally { console.error = oldError; resetElanousConfigDir(); resetUserConfig(); rmSync(stateDir, { recursive: true, force: true }); }
  // 출처: #45542 pregate aws2·msb1 — simCli 자식 spawn 이 부하에서 5초 기본을 넘어 시간초과 → finally 미실행으로 strict 설정이
  // 뒤 시험 7건에 번졌다(TEST-DECISIONS-CLI-HOST-FLAKY). 자식 spawn 한 번을 감당하는 한도.
}, 30_000);

test('a card without a tier says that the phone of the owner stays silent; first_class is written on the card', () => {
  const stateDir = root(), lines: string[] = [], errors: string[] = [], oldError = console.error;
  console.error = (line: string) => { errors.push(line); };
  const program = () => { const it = new Command(); registerDecisionsCommands(it, { humanTerminal: () => true, stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: line => lines.push(line) }); return it; };
  const raise = (...more: string[]) => { lines.length = 0; errors.length = 0; program().parse(['decisions', 'raise', '--agent', 'OP', '--title', '피치', '--category', 'scope', '--s', '상황', '--c', '문제', ...judgmentArgs,
    '--option', 'a=승인:배포', '--option', 'b=보류:일정 지연', '--recommend', 'a', '--why', '근거', '--no-xcheck', '시험', '--json', ...more], { from: 'user' }); return JSON.parse(lines[0]!) as { refs?: string[] }; };
  const silent = '대표 폰에는 울리지 않습니다 (울리려면 대표 몫의 카드에 --tier first_class)';
  try {
    expect(raise().refs).toBeUndefined();
    expect(errors).toEqual([silent]);
    expect(raise('--tier', 'first_class', '--ref', 'pr:1').refs).toEqual(['pr:1', 'tier:first_class', 'to:owner']);
    expect(errors).toEqual([]);
    expect(raise('--tier', 'first_class', '--kind', 'org').refs).toEqual(['tier:first_class']); // OP's own
    expect(errors).toEqual([silent]);
    expect(raise('--tier', 'first_class', '--kind', 'crown').refs).toEqual(['tier:first_class', 'to:owner']);
    expect(raise('--ref', 'tier:delegated').refs).toEqual(['tier:delegated']);
    expect(errors).toEqual([]);
    expect(() => raise('--tier', 'first')).toThrow('--tier must be one of');
    expect(() => raise('--tier', 'first_class', '--ref', 'tier:auto')).toThrow('not both');
  } finally { console.error = oldError; rmSync(stateDir, { recursive: true, force: true }); }
});

test('isolated decisions CLI skips adjudication and records the write target', () => {
  const stateDir = root();
  const events: Array<{ category: string; event: string; data: unknown }> = [];
  const observation = spyOn(debug, 'log').mockImplementation((category, event, data) => { events.push({ category, event, data }); });
  const lines: string[] = [];
  const hq: HqDeps = { store: { read: () => { throw new Error('HQ adjudicator contacted'); }, cas: () => { throw new Error('HQ adjudicator contacted'); } } };
  const cli = new Command();
  const raise = ['raise', '--agent', 'codex', '--title', 'Isolated?', '--category', 'scope', '--s', 'S.', '--c', 'C.', '--option', 'a=Yes:Proceed', '--option', 'b=No:Wait', '--skip-recommend', 'Unknown', '--json'];
  try {
    setElanousConfigDir(stateDir);
    registerDecisionsCommands(cli, { humanTerminal: () => true, stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: s => lines.push(s) }, hq);
    cli.parse(['decisions', ...withJudgment(raise), '--hq-override'], { from: 'user' });
    const entry = JSON.parse(lines.at(-1)!);
    cli.parse(['decisions', 'decide', entry.id, 'a', '--auto', '--agent', 'codex', '--delegation', 'isolated test', '--json'], { from: 'user' });
    expect(JSON.parse(lines.at(-1)!).choice).toBe('a');
    expect(events).toContainEqual({ category: 'hq.fence', event: 'skipped-isolated', data: { root: stateDir, command: 'decisions raise' } });
    expect(events).toContainEqual({ category: 'hq.fence', event: 'skipped-isolated', data: { root: stateDir, command: 'decisions decide' } });
    expect(events.filter(({ category, event }) => category === 'hq.fence' && event !== 'skipped-isolated')).toEqual([]);
  } finally { observation.mockRestore(); resetElanousConfigDir(); rmSync(stateDir, { recursive: true, force: true }); }
});

test('decision ledger outside the instance universe retains the HQ fence and observed override', () => {
  const instanceRoot = root();
  const outsideRoot = root();
  const store = fileLeaseStore(join(instanceRoot, 'hq', 'lease.json'), () => 100);
  const events: string[] = [];
  const hq: HqDeps = { store, config: { hostName: 'mbp', standby: 'msb1' }, hostPath: join(instanceRoot, 'host'), localPath: join(instanceRoot, 'local.json'), seenPath: join(instanceRoot, 'seen-generation'), now: () => 100,
    log: ((_category: string, event: string) => { events.push(event); }) as HqDeps['log'] };
  const lines: string[] = [];
  const errors: string[] = [];
  const error = spyOn(console, 'error').mockImplementation((line: string) => { errors.push(line); });
  const before = process.exitCode;
  const cli = new Command();
  const raise = ['raise', '--agent', 'codex', '--title', 'Fence?', '--category', 'scope', '--s', 'S.', '--c', 'C.', '--option', 'a=Yes:Proceed', '--option', 'b=No:Wait', '--skip-recommend', 'Unknown', '--json'];
  try {
    setElanousConfigDir(instanceRoot);
    registerDecisionsCommands(cli, { humanTerminal: () => true, stateDir: outsideRoot, resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: s => lines.push(s) }, hq);
    expect(store.cas(null, serializeLease({ holder: 'msb1', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);
    process.exitCode = 0;
    cli.parse(['decisions', ...withJudgment(raise)], { from: 'user' });
    expect(process.exitCode).toBe(4);
    expect(lines).toEqual([]);
    expect(errors.at(-1)).toContain('본부는 msb1 gen 2');
    expect(() => readFileSync(join(outsideRoot, 'decisions', 'decisions.jsonl'))).toThrow();
    cli.parse(['decisions', ...withJudgment(raise), '--hq-override'], { from: 'user' });
    expect(process.exitCode).toBe(4);
    expect(JSON.parse(lines.at(-1)!).status).toBe('open');
    expect(events).toContain('cli-override');
    expect(errors.some(line => line.includes('hq override: decisions raise'))).toBe(true);
    expect(effectiveInstanceRoot()).toBe(instanceRoot);
  } finally { process.exitCode = before ?? 0; error.mockRestore(); resetElanousConfigDir(); rmSync(instanceRoot, { recursive: true, force: true }); rmSync(outsideRoot, { recursive: true, force: true }); }
});

test('raise requires all judgment fields and routes seat proposals to the OP inbox', () => {
  const stateDir = root();
  const lines: string[] = [];
  const errors: string[] = [];
  const error = spyOn(console, 'error').mockImplementation((line: string) => { errors.push(line); });
  const cli = new Command();
  registerDecisionsCommands(cli, { humanTerminal: () => true, stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: line => lines.push(line) });
  const base = ['raise', '--agent', 'UX', '--title', 'Recommend a path', '--category', 'scope', '--s', 'Situation', '--c', 'Complication',
    '--q', 'Which path?', '--a', 'Use path A', '--option', 'a=Proceed:Apply', '--option', 'b=Wait:Pause', '--recommend', 'a', '--why', 'Safer', '--json'];
  const oldSeat = process.env.ELANOUS_SEAT;
  try {
    delete process.env.ELANOUS_SEAT;
    expect(() => cli.parse(['decisions', ...base], { from: 'user' })).toThrow('--pending-question required');
    expect(() => cli.parse(['decisions', ...base, '--pending-question', '   '], { from: 'user' })).toThrow('--pending-question required');
    expect(() => cli.parse(['decisions', ...base, '--pending-question', '근거: test'], { from: 'user' }))
      .toThrow('--pending-question missing: 무엇이 바뀌나·기본값 시 결과');
    expect(() => cli.parse(['decisions', ...base, '--pending-question', '근거:  \n무엇이 바뀌나: 변경됨\n기본값 시 결과: 현 상태 유지'], { from: 'user' }))
      .toThrow('--pending-question missing: 근거');
    expect(() => readFileSync(join(stateDir, 'decisions', 'decisions.jsonl'), 'utf8')).toThrow();

    process.env.ELANOUS_SEAT = 'UX';
    const judgment = ['--pending-question', '근거: 시험 자료\n무엇이 바뀌나: 적용 경로가 변경됨\n기본값 시 결과: 현 경로 유지'];
    const badRecommendation = [...base];
    badRecommendation[badRecommendation.indexOf('--recommend') + 1] = 'missing';
    expect(() => cli.parse(['decisions', ...badRecommendation, ...judgment], { from: 'user' })).toThrow('recommended option not found');
    expect(() => readFileSync(join(stateDir, 'msg', 'messages.db'), 'utf8')).toThrow();
    cli.parse(['decisions', ...base, ...judgment, '--xcheck', 'TC:근거 경로 확인', '--alternative', 'b', '--dissent', 'MK:표현 보완 필요',
      '--resume-question', 'auq:q1:abcde', '--run', 'run-x', '--due', '2099-10-01T01:00:00Z', '--track', 'UX', '--session', 'session-x'], { from: 'user' });
    const routed = JSON.parse(lines.at(-1)!);
    expect(routed).toMatchObject({ routedTo: 'OP' });
    const store = openMsgStore(join(stateDir, 'msg', 'messages.db'));
    try {
      const messages = store.list('OP');
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ from: 'UX', to: 'OP', kind: 'question' });
      expect(messages[0]!.body).toContain('대표 결정 제안: Recommend a path');
      expect(messages[0]!.body).toContain('기본값 시 결과: 현 경로 유지');
      expect(messages[0]!.body).toContain('교차 확인: TC — 근거 경로 확인');
      expect(messages[0]!.body).toContain('대안: b');
      expect(messages[0]!.body).toContain('이견: MK:표현 보완 필요');
      expect(messages[0]!.body).toContain('재개 연결: questionId=auq:q1:abcde · runId=run-x');
      expect(messages[0]!.body).toContain('후속 처리: OP 결정 카드에 --resume-question auq:q1:abcde --run run-x를 전달해 대기 런에 답을 기록');
      expect(messages[0]!.body).toContain('기한: 2099-10-01T01:00:00.000Z');
      expect(messages[0]!.body).toContain('발신 맥락: track=UX · session=session-x');
    } finally { store.close(); }
    expect(errors).toContain('한국어 문면 경고 — 대표 카드의 판단 재료와 선택지 문구를 한국어로 작성하세요.');
    expect(() => readFileSync(join(stateDir, 'decisions', 'decisions.jsonl'), 'utf8')).toThrow();

    const mostlyKorean = [...base];
    for (const [flag, value] of [['--title', '경로 결정'], ['--s', '요청이 올라왔다'], ['--c', '경로 선택이 필요하다'],
      ['--q', '어느 쪽으로 갈까?'], ['--a', '진행 전 확인한다'], ['--why', '운영 근거 확인']]) {
      mostlyKorean[mostlyKorean.indexOf(flag) + 1] = value;
    }
    const optionIndices = mostlyKorean.map((arg, index) => arg === '--option' ? index : -1).filter(index => index >= 0);
    mostlyKorean[optionIndices[0]! + 1] = 'a=진행:범위가 넓어진다';
    mostlyKorean[optionIndices[1]! + 1] = 'b=보류:현 범위를 유지한다';
    errors.length = 0;
    cli.parse(['decisions', ...mostlyKorean, ...judgment, '--xcheck', 'TC:Evidence is missing', '--dissent', 'This is dissent'], { from: 'user' });
    expect(errors).toContain('한국어 문면 경고 — 대표 카드의 판단 재료와 선택지 문구를 한국어로 작성하세요.');
    errors.length = 0;
    cli.parse(['decisions', ...mostlyKorean, ...judgment], { from: 'user' });
    expect(errors).toContain('교차 확인 없음 — --xcheck SEAT:메모 또는 --no-xcheck 이유');
    const routedStore = openMsgStore(join(stateDir, 'msg', 'messages.db'));
    try {
      expect(routedStore.list('OP')[1]!.body).toContain('교차 확인: TC — Evidence is missing');
      expect(routedStore.list('OP')[1]!.body).not.toContain('교차 확인: 미제공');
      expect(routedStore.list('OP')[1]!.body).not.toContain('교차 확인 생략 이유: missing');
    } finally { routedStore.close(); }
    errors.length = 0;
    cli.parse(['decisions', ...mostlyKorean, ...judgment, '--no-xcheck', 'No evidence available'], { from: 'user' });
    expect(errors).toContain('한국어 문면 경고 — 대표 카드의 판단 재료와 선택지 문구를 한국어로 작성하세요.');
    expect(errors).not.toContain('교차 확인 없음 — --xcheck SEAT:메모 또는 --no-xcheck 이유');
    const explicitSkipStore = openMsgStore(join(stateDir, 'msg', 'messages.db'));
    try { expect(explicitSkipStore.list('OP')[3]!.body).toContain('교차 확인 생략 이유: No evidence available'); }
    finally { explicitSkipStore.close(); }
  } finally {
    if (oldSeat === undefined) delete process.env.ELANOUS_SEAT;
    else process.env.ELANOUS_SEAT = oldSeat;
    error.mockRestore();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

// DECISION-TIERS-COORDINATOR-OWN (대표 12-02 14:4x): a seat proposal whose --kind is a coordinator's goes to that owner, not OP ·
// a crown category stays first_class through OP · no --kind keeps OP (the test above). Owners are literals (rule 11).
test('raise --kind routes a seat proposal to its coordinator owner; a crown category stays with OP', () => {
  const stateDir = root();
  const lines: string[] = [];
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const cli = new Command();
  registerDecisionsCommands(cli, { humanTerminal: () => true, stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: line => lines.push(line) });
  const card = (category: string) => ['raise', '--agent', 'TC', '--title', '손 재결속', '--category', category, '--s', '손이 멈췄다', '--c', '배정이 막혔다',
    '--option', 'a=재결속:다음 칸을 잡는다', '--option', 'b=대기:그대로 둔다', '--recommend', 'a', '--why', '배정 몫', '--no-xcheck', '단독 판단',
    '--pending-question', '근거: 시험\n무엇이 바뀌나: 손이 다시 돈다\n기본값 시 결과: 손이 쉰다', '--json'];
  const oldSeat = process.env.ELANOUS_SEAT;
  try {
    process.env.ELANOUS_SEAT = 'TC';
    cli.parse(['decisions', ...card('scope'), '--kind', 'hand-assign'], { from: 'user' });
    const routed = JSON.parse(lines.at(-1)!);
    expect(routed).toMatchObject({ routedTo: 'DSP', route: { kind: 'hand-assign', tier: 'delegated', rerouted: true } });
    cli.parse(['decisions', ...card('money'), '--kind', 'hand-assign'], { from: 'user' });
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ routedTo: 'OP', route: { tier: 'first_class' } });
    const store = openMsgStore(join(stateDir, 'msg', 'messages.db'));
    try {
      const dsp = store.list('DSP');
      expect(dsp).toHaveLength(1);
      expect(dsp[0]).toMatchObject({ from: 'TC', to: 'DSP', kind: 'question' });
      expect(dsp[0]!.body.startsWith('[결정 · 위임 hand-assign → DSP · 10분] 대표 결정 제안: 손 재결속')).toBe(true);
      expect(store.list('OP')).toHaveLength(1);
      expect(store.list('OP')[0]!.body.startsWith('대표 결정 제안: 손 재결속')).toBe(true);
    } finally { store.close(); }
  } finally {
    if (oldSeat === undefined) delete process.env.ELANOUS_SEAT;
    else process.env.ELANOUS_SEAT = oldSeat;
    error.mockRestore();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('decisions CLI fences raise/decide at generation, permits observed override and pre-lease bootstrap without altering reads', () => {
  const stateDir = root();
  const repoRoot = emptyGitRepo(join(stateDir, 'repo'));
  const store = fileLeaseStore(join(stateDir, 'lease.json'), () => 100);
  const logs: string[] = [];
  const hq: HqDeps = { store, config: { hostName: 'mbp', standby: 'msb1' }, hostPath: join(stateDir, 'host'), localPath: join(stateDir, 'hq-local.json'), seenPath: join(stateDir, 'seen-generation'), now: () => 100,
    log: ((_category: string, event: string) => { logs.push(event); }) as HqDeps['log'] };
  const lines: string[] = [];
  const errors: string[] = [];
  const prior = process.exitCode;
  const oldError = console.error;
  console.error = (line: string) => { errors.push(line); };
  const cli = new Command();
  registerDecisionsCommands(cli, { humanTerminal: () => true, stateDir, releaseRoot: join(stateDir, 'missing'), repoRoot }, { log: (s) => lines.push(s) }, hq);
  const run = (...args: string[]) => { lines.length = 0; cli.parse(['decisions', ...withJudgment(args)], { from: 'user' }); return lines[0]; };
  const raise = ['raise', '--agent', 'codex', '--title', 'Fence?', '--category', 'scope', '--s', 'S.', '--c', 'C.', '--option', 'a=Yes:Proceed', '--option', 'b=No:Wait', '--skip-recommend', 'Unknown', '--json'];
  try {
    process.exitCode = 0;
    const entry = JSON.parse(run(...raise)!);
    const path = join(stateDir, 'decisions', 'decisions.jsonl');
    const before = readFileSync(path, 'utf8');
    expect(store.cas(null, serializeLease({ holder: 'msb1', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);
    expect(run(...raise)).toBeUndefined();
    expect(process.exitCode).toBe(4);
    expect(errors.at(-1)).toBe('본부는 msb1 gen 2 — 원장 쓰기는 지금 본부로 보내라 (수동 우회: --hq-override, 관측)');
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(JSON.parse(run('show', entry.id, '--json')!).status).toBe('open');
    process.exitCode = 0;
    expect(run('decide', entry.id, 'a', '--auto', '--agent', 'codex', '--delegation', 'fence test')).toBeUndefined();
    expect(process.exitCode).toBe(4);
    expect(readFileSync(path, 'utf8')).toBe(before);
    process.exitCode = 0;
    expect(JSON.parse(run('decide', entry.id, 'a', '--auto', '--agent', 'codex', '--delegation', 'fence test', '--hq-override', '--json')!).choice).toBe('a');
    expect(process.exitCode).toBe(0);
    expect(logs).toContain('cli-override');
    expect(errors.some(line => line.includes('hq override: decisions decide'))).toBe(true);
    process.exitCode = 0;
    expect(JSON.parse(run(...raise, '--hq-override')!).status).toBe('open');
    expect(process.exitCode).toBe(0);
    expect(errors.some(line => line.includes('hq override: decisions raise'))).toBe(true);
  } finally { process.exitCode = prior ?? 0; console.error = oldError; rmSync(stateDir, { recursive: true, force: true }); }
});
test('CLI raises, filters, shows and records AUTO decisions; validation errors do not append', () => {
  const stateDir = root();
  const repoRoot = emptyGitRepo(join(stateDir, 'repo'));
  const lines: string[] = [];
  const program = new Command();
  registerDecisionsCommands(program, { humanTerminal: () => true, stateDir, releaseRoot: join(stateDir, 'missing'), repoRoot }, { log: s => lines.push(s) });
  const run = (...args: string[]) => { lines.length = 0; program.parse(['decisions', ...withJudgment(args)], { from: 'user' }); return lines[0]!; };
  const raise = ['raise', '--agent', 'codex', '--title', 'Publish?', '--category', 'publish', '--s', 'Draft exists.', '--c', 'Decision needed.', '--option', 'a=Publish:Public', '--option', 'b=Hold:Private', '--skip-recommend', 'Research takes time', '--json'];
  const entry = JSON.parse(run(...raise));
  expect(entry.id).toMatch(/^D-\d{8}-01$/);
  expect(JSON.parse(run('list', '--json'))).toHaveLength(1);
  expect(run('list')).toContain('권고 생략');
  expect(run('show', entry.id)).toContain('선택지 | 결과');
  expect(() => run('decide', entry.id, 'b', '--auto')).toThrow('delegation');
  expect(JSON.parse(run('decide', entry.id, 'b', '--auto', '--agent', 'codex', '--delegation', '대표 S 위임', '--json')).decidedBy).toMatchObject({ kind: 'auto', agent: 'codex' });
  expect(JSON.parse(run('list', '--status', 'decided', '--decided-by', 'auto', '--json'))).toHaveLength(1);
  expect(() => run('raise', ...raise.slice(1, -3), '--skip-recommend', ' ', '--json')).toThrow();
  expect(readFileSync(join(stateDir, 'decisions', 'decisions.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
});

test('CLI resume flags round-trip and decide invokes the injected writer; run alone and unsafe id fail in one line', () => {
  const stateDir = root();
  const lines: string[] = [];
  const calls: unknown[] = [];
  const program = new Command();
  registerDecisionsCommands(program, { humanTerminal: () => true, stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }),
    writeAnswer: answer => { calls.push(answer); } }, { log: value => lines.push(value) });
  const run = (...args: string[]) => { lines.length = 0; program.parse(['decisions', ...withJudgment(args)], { from: 'user' }); return lines[0]!; };
  const flags = ['raise', '--agent', 'codex', '--title', 'Publish?', '--category', 'publish', '--s', 'Draft.', '--c', 'Decision.',
    '--option', 'a=Publish:Public', '--option', 'b=Hold:Private', '--skip-recommend', 'Unknown', '--json'];
  expect(() => run(...flags, '--run', 'run-x')).toThrow('decisions: --run requires --resume-question');
  expect(() => run(...flags, '--resume-question', '../x')).toThrow('decisions: invalid resume questionId');
  expect(lines).toEqual([]);
  writePendingQuestion(createPendingQuestion('auq:q1:abcde', { questions: [{ id: 'scope_choice', header: 'Scope', question: 'Choose.', options: [
    { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
  ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
  const entry = JSON.parse(run(...flags, '--resume-question', 'auq:q1:abcde', '--run', 'run-x'));
  expect(entry.resume).toEqual({ questionId: 'auq:q1:abcde', runId: 'run-x' });
  expect(JSON.parse(run('show', entry.id, '--json')).resume).toEqual(entry.resume);
  expect(JSON.parse(run('decide', entry.id, 'a', '--auto', '--agent', 'codex', '--delegation', 'CLI test', '--json')).status).toBe('decided');
  expect(calls).toEqual([{ id: 'auq:q1:abcde', result: { answers: { scope_choice: 'a) Publish' } } }]);
  expect(readFileSync(join(stateDir, 'decisions', 'decisions.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
});

test('CLI reports durable decision with failed delivery and can retry only the answer after recovery', () => {
  const stateDir = root();
  const lines: string[] = [];
  const calls: unknown[] = [];
  let available = false;
  const program = new Command();
  registerDecisionsCommands(program, { humanTerminal: () => true, stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }),
    writeAnswer: answer => { if (!available) throw new Error('temporary'); calls.push(answer); } }, { log: value => lines.push(value) });
  const run = (...args: string[]) => { lines.length = 0; program.parse(['decisions', ...withJudgment(args)], { from: 'user' }); return lines[0]!; };
  const entry = JSON.parse(run('raise', '--agent', 'codex', '--title', 'Publish?', '--category', 'publish', '--s', 'Draft.', '--c', 'Decision.',
    '--option', 'a=Publish:Public', '--option', 'b=Hold:Private', '--skip-recommend', 'Unknown', '--resume-question', 'auq:q1:abcde', '--json'));
  writePendingQuestion(createPendingQuestion('auq:q1:abcde', { questions: [{ id: 'scope_choice', header: 'Scope', question: 'Choose.', options: [
    { label: 'Publish', description: 'Now' }, { label: 'Hold', description: 'Later' },
  ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
  const exitBefore = process.exitCode;
  const decided = run('decide', entry.id, 'a', '--auto', '--agent', 'codex', '--delegation', 'delivery test', '--note', 'Private memo');
  expect(decided).toContain('결정:');
  expect(decided).toContain('⚠ 답 전달 실패(auq:q1:abcde');
  expect(decided).toContain(`elanous decisions retry-answer ${entry.id}`);
  expect(process.exitCode).toBe(3);
  process.exitCode = exitBefore ?? 0;
  const events = readFileSync(join(stateDir, 'decisions', 'decisions.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  expect(events.at(-1)).toMatchObject({ type: 'decided', id: entry.id, choice: 'a' });
  expect(JSON.parse(run('show', entry.id, '--json'))).toMatchObject({ status: 'decided', choice: 'a', note: 'Private memo' });
  available = true;
  expect(JSON.parse(run('retry-answer', entry.id, '--json')).status).toBe('decided');
  expect(calls).toEqual([{ id: 'auq:q1:abcde', result: { answers: { scope_choice: 'a) Publish' }, otherText: { scope_choice: 'Private memo' } } }]);
  expect(readFileSync(join(stateDir, 'decisions', 'decisions.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
});

test('unknown actor is never silently attributed to elanous; historical options can be supplied through CLI', () => {
  const stateDir = root();
  const lines: string[] = [];
  const program = new Command();
  registerDecisionsCommands(program, { humanTerminal: () => true, stateDir, resolveVersion: () => ({ released: '0.2.5', dev: '0.2.6-dev.0', codename: null }) }, { log: s => lines.push(s) });
  const run = (...args: string[]) => { lines.length = 0; program.parse(['decisions', ...withJudgment(args)], { from: 'user' }); return lines[0]!; };
  const oldAgent = process.env.AI_AGENT;
  try {
    delete process.env.AI_AGENT;
    expect(() => run('raise', '--title', 'Publish?', '--category', 'publish', '--s', 'Draft.', '--c', 'Decision.', '--option', 'a=Publish:Public', '--option', 'b=Hold:Private', '--skip-recommend', 'Unclear')).toThrow('agent unknown');
    expect(() => readFileSync(join(stateDir, 'decisions', 'decisions.jsonl'))).toThrow();
    const { DecisionLedger } = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js');
    const normal = new DecisionLedger({ stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) }).raise({ title: 'Normal', category: 'scope', scqa: { s: 'Draft.', c: 'Choice.' }, options: [{ key: 'a', label: 'Yes', consequence: 'Proceed' }, { key: 'b', label: 'No', consequence: 'Hold' }], recommendation: { skipped: true, reason: 'Unknown' }, raisedBy: { agent: 'codex' } });
    expect(() => run('decide', normal.id, 'a', '--auto', '--delegation', 'Delegated', '--json')).toThrow('agent unknown');
    expect(run('show', normal.id)).toContain('codex');
    const item = new DecisionLedger({ stateDir }).importPending({ title: 'Historical', category: 'scope', scqa: { s: 'Original request.', c: 'No options recorded.' }, options: [], recommendation: { skipped: true, reason: 'Unknown' }, raisedBy: { agent: 'codex' }, refs: ['historical#H1'] });
    expect(() => run('add-options', item.id, '--option', 'a=Approve:Proceed', '--option', 'b=Decline:Stop')).toThrow('agent unknown');
    expect(JSON.parse(run('add-options', item.id, '--agent', 'codex', '--option', 'a=Approve:Proceed', '--option', 'b=Decline:Stop', '--json')).options).toHaveLength(2);
    expect(JSON.parse(run('decide', item.id, 'a', '--auto', '--agent', 'codex', '--delegation', 'historical test', '--json')).choice).toBe('a');
  } finally { if (oldAgent === undefined) delete process.env.AI_AGENT; else process.env.AI_AGENT = oldAgent; }
});

test('isolated CLI helper raises and decides a pending question', async () => {
  const stateDir = root();
  const raise = await simCli(['--test', stateDir, 'decisions', 'raise', '--agent', 'codex', '--title', 'CLI child decision', '--category', 'scope', '--s', 'Scope requested.', '--c', 'Choice required.', '--option', 'a=Accept:Expands scope', '--option', 'b=Decline:Keeps scope', '--skip-recommend', 'Needs investigation', '--pending-question', '근거: 요청 문서\n무엇이 바뀌나: 승인 시 범위 확장\n기본값 시 결과: 현재 범위 유지', '--resume-question', 'auq:q1:abcde', '--run', 'run-x', '--json'], {
    allowPaths: [['decisions']], stateRoot: stateDir,
  });
  expect(raise.exitCode, raise.stderr.slice(0, 500)).toBe(0);
  const id = JSON.parse(raise.stdout.trim()).id;
  writePendingQuestion(createPendingQuestion('auq:q1:abcde', { questions: [{ id: 'scope_choice', header: 'Scope', question: 'Choose.', options: [
    { label: 'Accept', description: 'Expand' }, { label: 'Decline', description: 'Keep' },
  ] }] }, undefined, {}, { surface: 'file', delivery: 'file', expiresAt: '2099-10-01T01:00:00.000Z' }), { root: () => stateDir });
  expect(readFileSync(join(stateDir, 'decisions', 'decisions.jsonl'), 'utf8')).toContain(id);
  // PR-1: a child process is not a person's terminal — the human decide is refused; the delegated decide still delivers.
  const refused = await simCli(['--test', stateDir, 'decisions', 'decide', id, 'a', '--json'], { allowPaths: [['decisions']], stateRoot: stateDir });
  expect(refused.exitCode).not.toBe(0);
  expect(refused.stderr).toContain('CLI는 사람 신원을 검증할 수 없어 human 결정을 기록하지 않는다');
  const decided = await simCli(['--test', stateDir, 'decisions', 'decide', id, 'a', '--auto', '--agent', 'codex', '--delegation', 'CLI child test', '--json'], {
    allowPaths: [['decisions']], stateRoot: stateDir,
  });
  expect(decided.exitCode, decided.stderr.slice(0, 500)).toBe(0);
  expect(JSON.parse(readFileSync(join(stateDir, 'ask-user-question', 'answers', `${encodeURIComponent('auq:q1:abcde')}.json`), 'utf8'))).toEqual({
    id: 'auq:q1:abcde', result: { answers: { scope_choice: 'a) Accept' } },
  });
  // 전달 실패(exit 3 · retry-answer 안내)·재전달 판정은 같은 등록 명령을 in-process 로 도는
  // «CLI reports durable decision with failed delivery…»·«CLI decide with no pending question…» 가 잠근다.
  // 실제 진입점 spawn 검증은 아래의 대용량 stdout 계약 한 건에 둔다.
}, 500000);

test('real CLI entrypoint preserves large JSON through a deliberately slow stdout consumer', async () => {
  const stateDir = root();
  const referenceFile = join(stateDir, 'list-reference.json');
  const slowFile = join(stateDir, 'list-slow.json');
  const cwd = join(import.meta.dir, '..', '..');
  try {
    const ledger = new DecisionLedger({ stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    for (let i = 0; i < 24; i++) {
      ledger.raise({ title: `Large decision ${i}`, category: 'scope', scqa: { s: `Situation ${i}.`, c: 'Choice required.' }, pendingQuestion: `Evidence ${i}: ${'x'.repeat(10_000)}`,
        options: [{ key: 'a', label: 'Yes', consequence: 'Proceed' }, { key: 'b', label: 'No', consequence: 'Wait' }],
        recommendation: { skipped: true, reason: 'Needs review' }, raisedBy: { agent: 'codex' } });
    }
    const reference = await simCli(['--test', stateDir, 'decisions', 'list', '--status', 'all', '--json'], {
      mode: 'spawn', allowPaths: [['decisions']], stateRoot: stateDir, cwd, timeoutMs: 120_000,
      stdoutFile: referenceFile,
    });
    expect(reference.exitCode, reference.stderr).toBe(0);
    const referenceBytes = readFileSync(referenceFile);
    expect(JSON.parse(referenceBytes.toString('utf8'))).toHaveLength(24);

    const slowFd = openSync(slowFile, 'w');
    let output: Awaited<ReturnType<typeof simCli>>;
    try {
      output = await simCli(['--test', stateDir, 'decisions', 'list', '--status', 'all', '--json'], {
        mode: 'spawn', allowPaths: [['decisions']], stateRoot: stateDir, cwd, timeoutMs: 120_000,
        onStdout: (chunk) => {
          writeSync(slowFd, chunk, undefined, 'utf8');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        },
      });
    } finally { closeSync(slowFd); }
    expect(output.exitCode, output.stderr).toBe(0);
    const bytes = readFileSync(slowFile);
    expect(bytes.byteLength).toBeGreaterThan(200_000);
    expect(bytes.equals(referenceBytes)).toBe(true);
    console.info(`decisions list bytes: reference=${referenceBytes.byteLength} slow=${bytes.byteLength}`);
    expect(JSON.parse(bytes.toString('utf8'))).toHaveLength(24);
  } finally { rmSync(stateDir, { recursive: true, force: true }); }
}, 260_000);

test('CLI decide with no pending question at all reports the failed delivery and the retry command', () => {
  const stateDir = root();
  const lines: string[] = [];
  const program = new Command();
  registerDecisionsCommands(program, { humanTerminal: () => true, stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: value => lines.push(value) });
  const run = (...args: string[]) => { lines.length = 0; program.parse(['decisions', ...withJudgment(args)], { from: 'user' }); return lines[0]!; };
  const entry = JSON.parse(run('raise', '--agent', 'codex', '--title', 'Scope?', '--category', 'scope', '--s', 'S.', '--c', 'C.',
    '--option', 'a=Small:Less', '--option', 'b=Large:More', '--recommend', 'a', '--why', 'safer', '--resume-question', 'auq:qmissing:abcde', '--run', 'run-x', '--json'));
  const exitBefore = process.exitCode;
  const out = JSON.parse(run('decide', entry.id, 'b', '--auto', '--agent', 'codex', '--delegation', 'delivery test', '--json'));
  expect(process.exitCode).toBe(3);
  process.exitCode = exitBefore ?? 0;
  expect(out).toMatchObject({ status: 'decided', choice: 'b', delivery: { ok: false, questionId: 'auq:qmissing:abcde' } });
  const events = readFileSync(join(stateDir, 'decisions', 'decisions.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  expect(events.filter((event: { type: string }) => event.type === 'decided')).toHaveLength(1);
});

test('DECISION-LEDGER-HUMAN-AUTH — CLI never attributes a TTY decision to a human', () => {
  expect([isHumanTerminal({}, true), isHumanTerminal({ ELANOUS_SEAT: 'TC-H-CC-3' }, true), isHumanTerminal({}, false), isHumanTerminal({ ELANOUS_SEAT: '  ' }, true)])
    .toEqual([true, false, false, true]);
  const stateDir = root();
  let terminal = false;
  const lines: string[] = [];
  const program = new Command();
  registerDecisionsCommands(program, { humanTerminal: () => terminal, stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: line => lines.push(line) });
  const run = (...args: string[]) => { lines.length = 0; program.parse(['decisions', ...withJudgment(args)], { from: 'user' }); return lines[0]!; };
  try {
    const raise = (title: string) => JSON.parse(run('raise', '--agent', 'codex', '--title', title, '--category', 'scope', '--s', 'S.', '--c', 'C.', '--option', 'a=Yes:Go', '--option', 'b=No:Wait', '--skip-recommend', 'Unknown', '--json')).id;
    const seatSide = raise('seat side');
    expect(() => run('decide', seatSide, 'a', '--json')).toThrow(HUMAN_DECIDE_REFUSED);
    expect(new DecisionLedger({ stateDir }).show(seatSide).status).toBe('open');
    expect(JSON.parse(run('decide', seatSide, 'a', '--auto', '--agent', 'codex', '--delegation', 'TC 위임', '--json')).decidedBy).toMatchObject({ kind: 'auto', agent: 'codex', origin: 'automation' });
    terminal = true;
    const person = raise('person');
    expect(() => run('decide', person, 'b', '--json')).toThrow(HUMAN_DECIDE_REFUSED);
    expect(new DecisionLedger({ stateDir }).show(person).status).toBe('open');
  } finally { rmSync(stateDir, { recursive: true, force: true }); }
});

test('preauth raise · list · revoke (RELEASE-PRESIGNED-AUTO) — the CLI raises the card and never signs it', async () => {
  const stateDir = root();
  const lines: string[] = [];
  const program = new Command();
  registerDecisionsCommands(program, { stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) }, { log: line => lines.push(line) });
  const run = async (...args: string[]) => { lines.length = 0; await program.parseAsync(['decisions', ...args], { from: 'user' }); return lines.join('\n'); };
  const raised = JSON.parse(await run('preauth', 'raise', '--version', '0.3.39', '--mode', 'auto', '--from', '2099-11-28T19:00:00.000Z', '--to', '2099-11-28T23:00:00.000Z', '--json'));
  expect(raised.ref).toMatch(/^release-preauth\/0\.3\.39\/auto\/20991128T190000Z\/20991128T230000Z\/[0-9a-f]{12}$/);
  expect(raised.status).toBe('open');
  const card = new DecisionLedger({ stateDir }).show(raised.id);
  expect(card.category).toBe('publish');
  expect(card.refs).toEqual([raised.ref]);
  expect(JSON.parse(await run('preauth', 'list', '--json'))).toEqual([{ id: raised.id, version: '0.3.39', mode: 'auto', from: '2099-11-28T19:00:00.000Z', to: '2099-11-28T23:00:00.000Z', state: 'awaiting-signature' }]);
  expect(JSON.parse(await run('preauth', 'revoke', raised.id, '--reason', 'not tonight', '--json'))).toEqual({ id: raised.id, revoked: true, already: false });
  expect(new DecisionLedger({ stateDir }).show(raised.id).proof).toBeUndefined();
});

test('a repeated incident source reference returns the same decision', () => {
  const stateDir = root();
  const cli = new Command();
  const lines: string[] = [];
  registerDecisionsCommands(cli, { stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) },
    { log: line => lines.push(line) });
  const oldSeat = process.env.ELANOUS_SEAT;
  try {
    delete process.env.ELANOUS_SEAT;
    const args = withJudgment(['raise', '--agent', 'codex', '--title', '사건 처리', '--category', 'scope',
      '--s', '사건이 상향됨', '--c', '담당자 기한이 지남', '--option', 'a=재배정:새 담당자를 지정',
      '--option', 'b=유지:기존 담당자 유지', '--skip-recommend', '추가 판단 필요',
      '--once-ref', 'incident:sample:2026-12-14T00:00:00.000Z:3', '--json']);
    cli.parse(['decisions', ...args], { from: 'user' });
    cli.parse(['decisions', ...args], { from: 'user' });
    expect(JSON.parse(lines[1]!).id).toBe(JSON.parse(lines[0]!).id);
    expect(new DecisionLedger({ stateDir }).list()).toHaveLength(1);
  } finally {
    if (oldSeat === undefined) delete process.env.ELANOUS_SEAT;
    else process.env.ELANOUS_SEAT = oldSeat;
    rmSync(stateDir, { recursive: true, force: true });
  }
});
