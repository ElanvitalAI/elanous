import type { RedWait } from '../gate-desk/red-wait.js';
import { countBookkeeping, type BookkeepingCount, type BookkeepingRow } from '../judge-queue/bookkeeping.js';
// `eln green status`: what the green command (./green-command.ts) wrote into its files, for a person. Files only: no git, no server, no brain. A number
// nobody wrote down is null («모름»), never 0. Also here: the record of the seeds that must be clean before more than one chunk may run.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ChecklistHistory } from '../../release-loop/checklist.js';
import { signatureGrade } from '../requirement-judge/evidence-grade.js';
import { countGreenTransitions } from '../../loops/greens-flow.js';
import type { Measurement } from '../undo-records/assessment.js';
import type { CarryBook } from './carry.js';
import { BRANCHES, type Branch, type ChunkOutcome } from './green-command-types.js';
import type { GreenPlan } from './green-command.js';
import { handsBookPath, readHandsBook, type Work } from './green-hands.js';
import { textsDir } from './green-hands-live.js';
import { prepareBookPath, readPrepareBook, type Need } from './green-prepare.js';
import { cardsPath, readCards, triageNumbers, VERDICTS, type TriageNumbers, type Verdict } from './green-triage.js';
import { readVerifyBook, verifyBookPath } from './green-verify.js';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** Where the stamping doors of ended chunks write their books. */
export const greenDoorsDir = (root: string): string => join(root, 'loop-agents/grid/green-doors');
export const seedRecordPath = (root: string): string => join(root, 'loop-agents/grid/green-seeds.json');
/** `count` = different seeds that ran to their end; the others count what those runs broke. */
export interface SeedRecord { readonly at: number; readonly commit: string; readonly count: number; readonly fell: number; readonly false: number; readonly lost: number; readonly endless: number }
export const SEEDS_WANTED = 200;

/** The lines that `src/ux-sim/sim-world/green-grid/run.ts … command` printed. A seed that was run twice counts by its last run. */
export function seedRecord(lines: readonly string[], commit: string, at: number): SeedRecord {
  const runs = new Map<number, { broken?: readonly string[] }>();
  for (const line of lines) { if (!line.startsWith('{"seed"')) continue; const run = JSON.parse(line) as { seed: number; broken?: readonly string[] }; runs.set(run.seed, run); }
  const all = [...runs.values()], of = (rule: number): number => all.reduce((n, r) => n + (r.broken ?? []).filter(b => b.startsWith(`${rule}: `)).length, 0);
  return { at, commit, count: all.filter(r => r.broken).length, fell: all.filter(r => !r.broken).length, false: of(1), lost: of(3), endless: of(5) };
}
/** Why no more than one chunk may run yet, or null. */
export function seedsRefuse(root: string): string | null {
  if (!existsSync(seedRecordPath(root))) return `씨앗 ${SEEDS_WANTED}개를 돌린 기록이 없습니다`;
  let r: SeedRecord; try { r = JSON.parse(readFileSync(seedRecordPath(root), 'utf8')) as SeedRecord; } catch { return '씨앗 기록을 읽을 수 없습니다'; }
  if (![r?.count, r?.fell, r?.false, r?.lost, r?.endless].every(n => Number.isInteger(n) && n >= 0)) return '씨앗 기록에 숫자가 빠졌습니다';
  if (r.count < SEEDS_WANTED) return `씨앗을 ${r.count}개만 돌렸습니다(${SEEDS_WANTED}개 필요)`;
  const bad = ([[r.fell, '도중에 멈춘 씨앗'], [r.false, '도장 문을 지난 거짓 초록'], [r.lost, '잃은 일'], [r.endless, '끝없는 기다림']] as const).filter(([n]) => n > 0).map(([n, what]) => `${what} ${n}`);
  return bad.length ? `마지막 씨앗 기록에 ${bad.join(', ')}이(가) 있습니다` : null;
}

export interface GreenStatus {
  readonly at: number; readonly step: number | null; readonly stepWhy: string | null; readonly width: number | null; /** minutes since the last round */ readonly planAge: number | null; readonly planOld: boolean;
  readonly yellow: number | null; readonly branches: Readonly<Partial<Record<Branch, number>>> | null;
  readonly captains: readonly { readonly batch: string; readonly cells: number; readonly minutes: number | null; readonly left: number }[] | null;
  readonly grades: Readonly<Record<'sim' | 'hybrid' | 'real' | 'unknown', number>> | null;
  readonly newGreen: { readonly hour: number; readonly day: number } | null;
  readonly stamps: { readonly made: number; readonly day: number } | null; readonly staleCells: number | null;
  readonly money: { readonly usd: number; readonly green: number; readonly each: number | null; /** judged chunks whose cost nobody could say */ readonly unknown: number } | null;
  /** cells proven by their scene */ readonly scenes: { readonly proving: number; readonly reading: number; readonly aside: readonly { readonly cell: string; readonly why: string }[]; readonly resting: readonly { readonly host: string; readonly why: string }[]; /** why no new cell is being measured */ readonly why: string | null } | null;
  /** the looks of green-triage@1 in the last day · null = there was none, or nobody can tell */ readonly triage: TriageNumbers | null;
  /** the work behind the cards (green-hands@1) · null = there was none yet, or nobody can tell */ readonly hands: { readonly goals: Readonly<Record<string, number>>; readonly ended: number; readonly back: number; readonly why: string; readonly reading: readonly string[]; readonly folder: string } | null;
  /** the four numbers of green-prepare@1; new green is above */ readonly prepare: { readonly readyHour: number; readonly stock: number; readonly running: number; readonly idle: number; readonly idleBy: Readonly<Partial<Record<Need, number>>>; readonly people: number; readonly age: number; readonly why: string | null; /** hours since somebody looked at the tests that the repair cells of main name · null = never */ readonly testsHours: number | null } | null;
  readonly bookkeeping: BookkeepingCount | null;
  /** scenes that wait after reds at the same head (gate-desk/red-wait.ts) */ readonly redWaits?: { readonly n: number; readonly newHead: number; readonly oldest: { readonly cell: string; readonly since: string } | null } | null;
  /** what stops new chunks */ readonly stops: readonly string[]; /** what could not be read, and why */ readonly unknown: readonly string[];
}
export interface StatusSources { readonly root: string; /** has the stamps */ readonly stampRoot: string; readonly now: number; readonly history: () => readonly ChecklistHistory[]; readonly cells?: () => readonly { readonly status: string; readonly evidence?: string }[]; readonly values: () => { readonly width: number; readonly plan_min: number } }

const SAID: readonly (readonly [RegExp, string])[] = [
  [/^width stops new chunks|^stop switch|^width 0/u, '폭이 0 이라 멈춰 있습니다'], [/^hour money limit/u, '한 시간 돈 한도에 닿았습니다'], [/^day money limit/u, '하루 돈 한도에 닿았습니다'],
  [/^HQ load limit/u, '본부가 바빠서 기다립니다'], [/^no brain has room/u, '두뇌에 남은 자리가 없습니다'], [/^false cell needs a cause/u, '거짓이 나온 칸의 까닭을 아직 모릅니다'],
  [/^(?:value|ledger) unreadable: (.*)/u, '운영 값이나 장부를 읽을 수 없습니다($1)'], [/^cannot read: (.*)/u, '자료를 읽을 수 없습니다($1)'], [/^no cell is ready to be lent; (\d+) wait, most often: (.*)/u, '지금 빌려줄 칸이 없습니다. $1칸이 기다립니다($2)'], [/^no cell is ready to be lent/u, '지금 빌려줄 칸이 없습니다'], [/^no cell is left to prove/u, '재어 볼 칸이 없습니다'], [/^no server has room/u, '빈 서버가 없습니다'], [/^no body of this graph prepares cells yet/u, '준비하는 몸이 아직 붙지 않았습니다'], [/^no cell is left that a body here can prepare/u, '준비할 칸이 없습니다'], [/^(\d+) of (\d+) second readings gave/u, '다시 본 $2칸 가운데 $1칸의 처분이 달라 멈췄습니다'], [/^start facts are unavailable/u, '시작해도 되는지 볼 자료가 없습니다'],
  [/^(\d+) of the (\d+) cells this step needs were lent/u, '이 단계에 필요한 $2칸 가운데 $1칸을 빌려줬습니다'], [/^no false cell, and (\d+) of (\d+) cells.*/u, '거짓 없이 $2칸 가운데 $1칸이 끝났습니다'], [/^(\d+) of (\d+) cells came to an end.*/u, '$2칸 가운데 $1칸이 끝났습니다'],
  [/^chunk (\S+) called (.*) proven, and another server did not/u, '묶음 $1 의 $2 이(가) 거짓이라 한 단계 내렸습니다'], [/^(\d+) of (\d+) servers went away.*/u, '서버 $2대 가운데 $1대가 한꺼번에 사라져 한 단계 내렸습니다'], [/^a chunk of this step had a false cell/u, '이 단계에서 거짓이 나왔습니다'],
];
/** A reason of the graph in plain Korean; one it does not know stays as it was written. */
export function plain(why: string): string { for (const [re, ko] of SAID) if (re.test(why)) return why.replace(re, ko); return `적힌 까닭: ${why}`; }

class Known extends Error {}
const causeOf = (e: unknown): string => e instanceof Known ? e.message : (e as NodeJS.ErrnoException).code === 'ENOENT' ? '아직 기록이 없음' : '읽을 수 없음';

export function greenStatus(s: StatusSources): GreenStatus {
  const unknown: string[] = [], grid = join(s.root, 'loop-agents/grid');
  const ask = <T>(name: string, read: () => T): T | null => { try { return read(); } catch (e) { unknown.push(`${name}: ${causeOf(e)}`); return null; } };
  const json = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T, num = (...n: unknown[]): void => { if (!n.every(x => typeof x === 'number' && Number.isFinite(x) && x >= 0)) throw new Error('a number is missing'); };
  const bookkeepingPath = join(s.root, 'loop-agents/judge-butler/last-tick.json');
  const bookkeeping = existsSync(bookkeepingPath) ? ask('서류만 기다리는 칸', () => {
    const report = json<{ partial?: boolean; bookkeeping?: BookkeepingRow[] }>(bookkeepingPath);
    if (report.partial || !Array.isArray(report.bookkeeping)) throw new Known('판정 집사의 온전한 기록이 없음');
    return countBookkeeping(report.bookkeeping);
  }) : null;
  const redWaits = existsSync(bookkeepingPath) ? ask('빨강 뒤에 기다리는 장면', () => {
    const rows = json<{ redWaits?: readonly RedWait[] }>(bookkeepingPath).redWaits; if (!Array.isArray(rows)) throw new Known('마지막 바퀴가 적지 않음');
    return { n: rows.length, newHead: rows.filter(r => r.until === null).length, oldest: rows[0] ? { cell: rows[0].cell, since: rows[0].since } : null };
  }) : null;
  const values = ask('운영 값', () => { const v = s.values(); num(v.width, v.plan_min); return v; });
  const plan = ask('총괄의 마지막 바퀴', () => { const p = json<GreenPlan>(join(grid, 'green-command-plan.json')); num(p.at, p.step); if (typeof p.why !== 'string' || !Array.isArray(p.chunks)) throw new Error('broken'); if (p.seen) num(p.seen.yellow, p.seen.parts, p.seen.proven, ...Object.values(p.seen.branches)); return p; });
  // A plan of a stopped round has step 0: the step itself is in the book then.
  const step = plan?.step || ask('단계', () => { const b = json<{ step: number }>(join(s.root, 'green-command-step/book.json')); num(b.step); return b.step; });
  if (plan && !plan.seen) unknown.push('갈래별 칸 수: 마지막 바퀴가 판을 읽지 못함');
  const books = (dir: string): string[] => readdirSync(dir).filter(f => f.endsWith('.json') && !['green-command-plan.json', 'green-seeds.json', 'green-verify.json', 'green-prepare.json', 'green-hands.json'].includes(f)).map(f => join(dir, f));
  const captains = ask('도는 캡틴', () => books(grid).flatMap(file => {
    const b = json<CarryBook>(file); num(b.until); if (b.over || b.until <= s.now) return [];
    return [{ batch: b.batch, cells: new Set(b.chunk.envelopes.flatMap(e => e.measurement?.locked.map(c => c.cell) ?? [])).size, minutes: b.begunAt ? Math.round((s.now - b.begunAt) / MIN) : null, left: Math.round((b.until - s.now) / MIN) }];
  }));
  const newGreen = ask('새 초록', () => { const h = s.history(); if (!h.length) throw new Known('판의 기록이 비어 있음'); return { hour: countGreenTransitions(h, s.now), day: countGreenTransitions(h, s.now, DAY) }; });
  const grades = s.cells ? ask('초록 등급', () => {
    const counts = { sim: 0, hybrid: 0, real: 0, unknown: 0 };
    for (const cell of s.cells!()) if (cell.status === 'green' || cell.status === 'done') counts[signatureGrade(cell.evidence ?? '')]++;
    return counts;
  }) : null;
  const stamps = ask('도장', () => {
    const red = readFileSync(join(s.stampRoot, 'undo-records/records.jsonl'), 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l) as Measurement).filter(r => r.without === 'red');
    return { made: red.length, day: red.filter(r => { const t = Date.parse(r.time); return t <= s.now && t > s.now - DAY; }).length };
  });
  const money = ask('칸당 돈', () => {
    const judged = books(greenDoorsDir(s.root)).flatMap(file => json<{ outcome?: ChunkOutcome }>(file).outcome ?? []); if (!judged.length) throw new Known('판정을 마친 묶음이 아직 없음');
    const known = judged.filter(o => o.money !== null); if (!known.length) throw new Known('돈을 적은 묶음이 없음');
    const usd = known.reduce((n, o) => n + o.money!, 0), green = known.reduce((n, o) => n + o.stamped.length, 0); num(usd); return { usd, green, each: green ? usd / green : null, unknown: judged.length - known.length };
  });
  const scenes = ask('장면 증명', () => {
    if (!existsSync(verifyBookPath(s.root))) throw new Known('아직 기록이 없음');
    const b = readVerifyBook(s.root), kind = (k: string): number => b.doors.filter(d => d.kind === k).length;
    return { proving: kind('prove'), reading: kind('read'), aside: Object.entries(b.aside).map(([cell, a]) => ({ cell, why: a.why })), resting: Object.entries(b.rests ?? {}).map(([host, r]) => ({ host, why: r.why })), why: b.said ? plain(b.said) : null };
  });
  const prepare = ask('준비', () => {
    if (!existsSync(prepareBookPath(s.root))) throw new Known('아직 기록이 없음');
    const b = readPrepareBook(s.root); num(b.at, b.stock); return { readyHour: b.ready.filter(r => r.at <= s.now && r.at > s.now - HOUR).length, stock: b.stock, running: b.bundles.length, idle: Object.values(b.idle).reduce((n, x) => n + x, 0), idleBy: b.idle, people: Object.keys(b.people).length, age: Math.max(0, Math.floor((s.now - b.at!) / MIN)), why: b.said ? plain(b.said) : null, testsHours: b.tests ? Math.floor((s.now - b.tests) / HOUR) : null };
  });
  const hands = existsSync(handsBookPath(s.root)) ? ask('카드 뒤의 몸', () => {
    const b = readHandsBook(s.root), goals: Record<string, number> = {}; for (const g of b.goals) goals[g.kind] = (goals[g.kind] ?? 0) + 1; const day = b.ended.filter(e => s.now - e.at < DAY && e.kind !== 'hold');
    return { goals, ended: day.length, back: day.reduce((n, e) => n + e.failed, 0), why: day.filter(e => e.why).at(-1)?.why ?? '', reading: b.reading ?? [], folder: textsDir(s.root) };
  }) : null;
  const triage = existsSync(cardsPath(s.root)) ? ask('트리아지', () => triageNumbers(readCards(s.root), s.now - DAY)) : null;
  const planAge = plan ? Math.max(0, Math.floor((s.now - plan.at) / MIN)) : null, planOld = !!plan && !!values && (plan.at > s.now || s.now - plan.at > values.plan_min * MIN);
  const stops: string[] = []; if (values?.width === 0) stops.push('폭이 0 이라 멈춰 있습니다'); if (!values) stops.push('운영 값을 읽을 수 없습니다');
  if (planOld) stops.push(`총괄의 마지막 바퀴가 ${planAge}분 전이라 낡았습니다`);
  if (plan && !plan.chunks.length) { const why = plain(plan.why); if (!stops.includes(why)) stops.push(why); }
  return { at: s.now, step, stepWhy: plan?.stepWhy ? plain(plan.stepWhy) : null, width: values?.width ?? null, planAge, planOld, yellow: plan?.seen?.yellow ?? null, branches: plan?.seen?.branches ?? null, captains, grades, newGreen, stamps, staleCells: plan?.seen ? plan.seen.branches['stale-stamp'] ?? 0 : null, money, scenes, prepare, hands, triage, bookkeeping, redWaits, stops, unknown };
}

const NAMES: Readonly<Record<Branch, string>> = { person: '사람이 정할 것', 'copied-rows': '글이 베껴진 것', landing: '착지를 기다림', 'new-scene': '장면이 없음', 'fix-scene': '장면을 고쳐야 함', 'find-lines': '아직 안 잼', 'write-list': '부분표가 없음', 'stale-stamp': '도장이 낡음', receipt: '영수가 필요함', waits: '그 밖에 기다림' };
const STEPS: Readonly<Record<Need, string>> = { close: '닫을 것', rewrite: '글 고치기', 'write-scene': '장면 쓰기', 'fix-scene': '고침을 빼도 초록인 장면', rescene: '핵심을 안 보는 장면', repair: 'main 에서 빨강', trace: '제품을 바꾼 착지 찾기', 'live-rows': '실기기 줄 나누기', implement: '구현', measure: '재기', 'sign-wait': '서명 기다림' };
const SORTED: Readonly<Record<Verdict, string>> = { again: '다시 재기', method: '방법만 바꾸기', words: '글 고치기', scene: '장면 고치기', rebuild: '재구현', split: '쪼개기', merge: '합치기', close: '닫기', person: '사람' };
function triageText(t: TriageNumbers): string {
  const cards = VERDICTS.filter(v => t.verdicts[v]).map(v => `${SORTED[v]} ${t.verdicts[v]}`).join(', ') || '카드 없음', time = Object.entries(t.minutes).filter(([d]) => d !== 'D0').map(([d, m]) => `${d} ${m}분`).join(', ') || '모름';
  const dodged = Object.entries(t.brains).map(([b, x]) => `${b} ${x.looks}번 가운데 ${x.dodged}번`).join(', ') || '없음';
  return `트리아지(지난 하루): ${cards} · 한 번 보는 데 ${time} · 피한 답 ${dodged} · 다른 회사가 다시 본 ${t.second.read}칸 가운데 처분이 다른 것 ${t.second.differ}`;
}
const WORKS: Readonly<Record<Work, string>> = { shared: '공용 부품', scene: '장면', text: '글', product: '재구현', bind: '글을 보드에', evidence: 'PR 묶기', hold: '보류 걸기' };
const handsText = (h: NonNullable<GreenStatus['hands']>): string => `카드 뒤의 몸: 도는 일 ${Object.values(h.goals).reduce((a, b) => a + b, 0)}${Object.keys(h.goals).length ? ` (${Object.entries(h.goals).map(([k, n]) => `${WORKS[k as Work]} ${n}`).join(', ')})` : ''} · 지난 하루에 끝난 일 ${h.ended} · 결과 없이 돌아온 칸 ${h.back}${h.why ? ` (마지막 까닭: ${h.why})` : ''}${h.reading.length ? ` · DIRECTOR 가 읽을 새 글 ${h.reading.length} (${h.folder})` : ''}`;
const NEED_ORDER = Object.keys(STEPS) as Need[];
export function statusText(s: GreenStatus): string {
  const n = (x: number | null | undefined, unit = ''): string => x === null || x === undefined ? '모름' : `${x}${unit}`, usd = (x: number): string => `$${x.toFixed(2)}`;
  const round = s.planAge === null ? '모름' : `${s.planAge}분 전${s.planOld ? ' (낡음)' : ''}`;
  const kinds = s.branches ? BRANCHES.filter(b => s.branches![b]).map(b => `${NAMES[b]} ${s.branches![b]}`).join(', ') || '없음' : '갈래별 칸 수 모름';
  const captains = s.captains === null ? '모름' : s.captains.map(c => `${c.batch} ${c.cells}칸, ${c.minutes === null ? '시작 시각 모름' : `${c.minutes}분째`}, ${c.left}분 남음`).join(' / ') || '없음';
  const money = !s.money ? '모름' : `${s.money.each === null ? '모름, 초록이 된 칸이 없음' : usd(s.money.each)} (모두 ${usd(s.money.usd)}, ${s.money.green}칸${s.money.unknown ? `, 돈을 모르는 묶음 ${s.money.unknown}개` : ''})`;
  return [
    `단계 ${n(s.step)} · 폭 ${n(s.width)} · 까닭: ${s.stepWhy ?? '모름'}`,
    `마지막 바퀴: ${round}`,
    `노랑 ${n(s.yellow, '칸')}: ${kinds}`,
    `도는 캡틴: ${captains}`,
    `초록 등급: ${s.grades ? `sim ${s.grades.sim} · hybrid ${s.grades.hybrid} · real ${s.grades.real} · grade unknown ${s.grades.unknown}` : '모름'}`,
    `새 초록: 지난 한 시간 ${n(s.newGreen?.hour)} · 지난 하루 ${n(s.newGreen?.day)}`,
    `도장: 모두 ${n(s.stamps?.made)} · 지난 하루 ${n(s.stamps?.day)} · 도장이 낡은 칸 ${n(s.staleCells)}`,
    `초록 한 칸에 든 돈: ${money}`,
    `장면으로 증명: ${s.scenes ? `서버에서 재는 중 ${s.scenes.proving} · 읽는 중 ${s.scenes.reading} · 옆에 둔 칸 ${s.scenes.aside.length}${s.scenes.aside.length ? ` (${s.scenes.aside.slice(0, 3).map(a => `${a.cell}: ${a.why}`).join(' / ')})` : ''} · 쉬는 서버 ${s.scenes.resting.length}${s.scenes.resting.length ? ` (${s.scenes.resting.map(a => `${a.host}: ${a.why}`).join(' / ')})` : ''}${s.scenes.why ? ` · 새로 재지 않는 까닭: ${s.scenes.why}` : ''}` : '모름'}`,
    `준비: ${s.prepare ? `지난 한 시간에 끝난 칸 ${s.prepare.readyHour} · 재기를 기다리는 칸 ${s.prepare.stock} · 준비 중인 묶음 ${s.prepare.running} · 할 몸이 없는 노랑 ${s.prepare.idle}${s.prepare.idle ? ` (${NEED_ORDER.filter(n => s.prepare!.idleBy[n]).map(n => `${STEPS[n]} ${s.prepare!.idleBy[n]}`).join(', ')})` : ''} · 세 번 돌아와 사람을 기다리는 칸 ${s.prepare.people}${s.prepare.age > 15 ? ` · ${s.prepare.age}분 전 기록` : ''}${s.prepare.why ? ` · ${s.prepare.why}` : ''}` : '모름'}`,
    ...(s.prepare && (s.prepare.testsHours === null || s.prepare.testsHours >= 24) ? [`main 시험을 새로 본 사람이 없음: ${s.prepare.testsHours === null ? '기록이 없습니다' : `마지막은 ${s.prepare.testsHours}시간 전입니다`}. 그동안 고장 칸(FU-MAIN)은 닫히지 않습니다`] : []),
    ...(s.triage ? [triageText(s.triage)] : []),
    ...(s.hands ? [handsText(s.hands)] : []),
    ...(s.redWaits ? [`같은 장면이 두 번 빨강이라 기다림: ${s.redWaits.n} (새 head 를 기다림 ${s.redWaits.newHead})${s.redWaits.oldest ? ` · 가장 오래된 것 ${s.redWaits.oldest.cell}, ${new Date(Date.parse(s.redWaits.oldest.since) + 9 * 3_600_000).toISOString().slice(5, 16).replace('T', ' ')} 부터` : ''}`] : []),
    ...(s.bookkeeping ? [`서류만 기다리는 칸: ${s.bookkeeping.total} (번호 ${s.bookkeeping.causes.number.length}: ${s.bookkeeping.causes.number.join(', ') || '없음'} · 후속 ${s.bookkeeping.causes['follow-up'].length}: ${s.bookkeeping.causes['follow-up'].join(', ') || '없음'} · 주소 ${s.bookkeeping.causes.address.length}: ${s.bookkeeping.causes.address.join(', ') || '없음'})`] : []),
    `새 묶음을 막는 것: ${s.stops.join(' / ') || (s.planAge === null ? '모름' : '없음')}`,
    ...(s.unknown.length ? [`모르는 것: ${s.unknown.join(' / ')}`] : []),
  ].join('\n');
}
