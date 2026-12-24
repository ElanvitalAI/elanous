/**
 * OP-PROXY-LESSON-LOOP — synthetic receipt for the Claude OP proxy lesson loop, in a throwaway test universe.
 *
 *   bun run src/loops/op-proxy-lesson-receipt.ts --universe test --synthetic-receipt
 *
 * Injects «[Claude OP 대행]» incidents into a fresh message store and the next hourly retro, then records — as one JSON
 * receipt — what was observed for each scenario the cell's done-when names: one card per incident bound to its message
 * id, signal readback in the next retro, the required retro items and the op-eval first line, an actionless retro left
 * incomplete, the proxy-count KPI before/after (and its fall once the hour passes), duplicate/concurrent injection,
 * card-write and readback failures, restart, and a large incident body. Exit 0 only when every scenario passes.
 * Never touches the live message store or seat state: every path is under a fresh tmpdir.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MsgStore } from '../msg/msg-store.js';
import { proxyLessonReport, rescanProxyLessons } from '../msg/op-proxy-lesson.js';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { retroDraft, unfilledRetroSections } from './trigger-nodes.js';

export interface LessonLoopScenario { readonly id: string; readonly required: boolean; readonly pass: boolean; readonly observed: Record<string, unknown> }
export interface LessonLoopReceipt { readonly universe: 'test'; readonly at: string; readonly root: string; readonly pass: boolean; readonly scenarios: readonly LessonLoopScenario[] }

const PROXY = '[Claude OP 대행]';
const OP_EVAL_FIRST = 'op-eval 합성 첫 줄';
/** The graph that declares the hourly retro node (op-hourly-retro) — its id, read from the declaration. */
const RETRO_GRAPH = fileURLToPath(new URL('../../graphs/triggers/op-hourly-retro.yaml', import.meta.url));
function retroGraphId(): string {
  const doc = readGraphFile(RETRO_GRAPH) as { graph_id?: unknown; nodes?: { recipe?: unknown }[] } | null;
  if (typeof doc?.graph_id !== 'string' || !Array.isArray(doc.nodes) || !doc.nodes.some(n => n?.recipe === 'cmd:trigger-retro-draft'))
    throw new Error(`no retro-draft node declared in ${RETRO_GRAPH}`);
  return doc.graph_id;
}

function incidentBody(blocker: number, signal: string, extra = ''): string {
  return `${PROXY} msg:${blocker} 복구\n놓친 이유: 대기열 경보 누락\n다음 감지 신호: ${signal}\n행동: 대기열 점검\n이전 행동: 대기열 재시작\n이전 결과: 실패${extra}`;
}
function universe(root: string, name: string) {
  const dir = join(root, name); mkdirSync(dir, { recursive: true });
  const path = join(dir, 'messages.db');
  return { dir, path, store: new MsgStore(path), db: new Database(path) };
}
function cardCount(db: Database, id: number): number {
  const table = db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='op_proxy_lesson_drafts'").get();
  return table ? (db.query('SELECT count(*) AS n FROM op_proxy_lesson_drafts WHERE message_id=?').get(id) as { n: number }).n : 0;
}
function draftRetro(dir: string, runId: string, now: Date, proxyReport: (now: Date) => string[]): string {
  const seat = join(dir, 'seat');
  mkdirSync(join(seat, 'OP', 'retro'), { recursive: true });
  const file = join(seat, 'OP', 'retro', `${runId}.md`);
  retroDraft({ graphId: retroGraphId(), runId, input: { stage: 'shadow', window: now.toISOString(), attempt: 1, shadowDir: join(dir, 'shadow'), vars: { stateRoot: join(dir, 'state'), seatState: seat } },
    nodeInput: { seat: 'OP', file, measures: [{ label: '6능력·바탕(op-eval)', cmd: ['synthetic'] }] } },
    { now: () => now, run: () => ({ status: 0, stdout: `${OP_EVAL_FIRST}\n제외할 둘째 줄`, stderr: '' }), proxyReport });
  return file;
}
/** Fill the retro's judgement lines as OP would; `action` is the one the actionless case leaves empty. */
function fillRetro(text: string, blocker: number, action: string): string {
  return text.replace('- 원인 가설: ', '- 원인 가설: 경보 누락').replace('- 다음 손잡이: ', '- 다음 손잡이: 점검')
    .replace('- 저해 근거 ID: ', `- 저해 근거 ID: msg:${blocker}`).replace('- 구조 가설: ', '- 구조 가설: 큐 알림 결손')
    .replace('- 이전 행동 결과: ', '- 이전 행동 결과: 실패').replace('- 이번 실행 행동: ', `- 이번 실행 행동: ${action}`);
}
type Outcome = { pass: boolean; observed: Record<string, unknown> };
async function scenario(id: string, required: boolean, fn: () => Outcome | Promise<Outcome>): Promise<LessonLoopScenario> {
  try { const r = await fn(); return { id, required, pass: r.pass, observed: r.observed }; }
  catch (error) { return { id, required, pass: false, observed: { error: error instanceof Error ? error.message : String(error) } }; }
}

export async function runLessonLoopReceipt(opts: { root?: string; now?: Date } = {}): Promise<LessonLoopReceipt> {
  const root = opts.root ?? mkdtempSync(join(tmpdir(), 'op-proxy-lesson-receipt-'));
  const scenarios: LessonLoopScenario[] = [];

  // ① incident → one bound card → next retro reads the signal back, carries required items + op-eval first line; KPI before/after/fall.
  scenarios.push(await scenario('incident-card-retro-kpi', true, () => {
    const u = universe(root, 'main');
    try {
      const before = proxyLessonReport(u.db, new Date())[0]!;
      const blocker = u.store.post({ from: 'TC', to: 'OP', body: '대기열이 멈춤' }, { dedupe: false });
      const incident = u.store.post({ from: 'CLAUDE-OP', to: 'OP', body: incidentBody(blocker.id, 'synthetic-queue-recovered') }, { dedupe: false });
      const signal = u.store.post({ from: 'TC', to: 'OP', body: 'synthetic-queue-recovered' }, { dedupe: false });
      const now = new Date(Date.now() + 1000);
      const report = proxyLessonReport(u.db, now);
      const later = proxyLessonReport(u.db, new Date(now.getTime() + 2 * 3_600_000))[0]!;
      const file = draftRetro(u.dir, 'next', now, () => report);
      const draft = readFileSync(file, 'utf8');
      const filled = fillRetro(draft, blocker.id, '격리 큐 감시 기록');
      const kpi = (line: string) => Number(/최근 1시간 (\d+)건/u.exec(line)?.[1] ?? NaN);
      const observed = {
        incident: `msg:${incident.id}`, cards: cardCount(u.db, incident.id),
        readback: draft.includes(`관측 msg:${signal.id}`), opEvalFirstLine: draft.includes(OP_EVAL_FIRST) && !draft.includes('제외할 둘째 줄'),
        requiredItems: ['- 저해 근거 ID:', '- 구조 가설:', '- 이번 실행 행동:', '- 이전 행동 결과:'].every(l => draft.includes(l)),
        filledComplete: unfilledRetroSections(filled).length === 0,
        kpiBefore: kpi(before), kpiAfter: kpi(report[0]!), kpiLater: kpi(later),
      };
      return { observed, pass: observed.cards === 1 && observed.readback && observed.opEvalFirstLine && observed.requiredItems && observed.filledComplete
        && observed.kpiBefore === 0 && observed.kpiAfter === 1 && observed.kpiLater < observed.kpiAfter };
    } finally { u.db.close(); u.store.close(); }
  }));

  // ② an actionless retro stays incomplete (empty and «없음»).
  scenarios.push(await scenario('actionless-retro-incomplete', true, () => {
    const u = universe(root, 'actionless');
    try {
      const blocker = u.store.post({ from: 'TC', to: 'OP', body: '대기열이 멈춤' }, { dedupe: false });
      u.store.post({ from: 'CLAUDE-OP', to: 'OP', body: incidentBody(blocker.id, 'sig-actionless') }, { dedupe: false });
      const now = new Date(Date.now() + 1000);
      const draft = readFileSync(draftRetro(u.dir, 'actionless', now, n => proxyLessonReport(u.db, n)), 'utf8');
      const observed = { empty: unfilledRetroSections(fillRetro(draft, blocker.id, '')).length, none: unfilledRetroSections(fillRetro(draft, blocker.id, '없음')).length };
      return { observed, pass: observed.empty === 1 && observed.none === 1 };
    } finally { u.db.close(); u.store.close(); }
  }));

  // ③ the same incident rescanned and recorded by two processes at once → one card.
  scenarios.push(await scenario('duplicate-and-concurrent-one-card', true, async () => {
    const u = universe(root, 'concurrent');
    try {
      const incident = u.store.post({ from: 'CLAUDE-OP', to: 'OP', body: incidentBody(1, 'sig-concurrent') }, { dedupe: false });
      u.db.close();
      const mod = new URL('../msg/op-proxy-lesson.ts', import.meta.url).pathname;
      const script = `import { Database } from 'bun:sqlite'; import { rescanProxyLessons } from ${JSON.stringify(mod)};
        const db = new Database(${JSON.stringify(u.path)}); db.exec('PRAGMA busy_timeout=5000'); rescanProxyLessons(db); rescanProxyLessons(db); db.close();`;
      const kids = [0, 1].map(() => Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'pipe' }));
      const codes = await Promise.all(kids.map(k => Promise.race([k.exited, new Promise<number>(r => setTimeout(() => { k.kill(); r(-1); }, 20_000))])));
      const db = new Database(u.path);
      try {
        rescanProxyLessons(db);
        const observed = { childExit: codes, cards: cardCount(db, incident.id) };
        return { observed, pass: codes.every(c => c === 0) && observed.cards === 1 };
      } finally { db.close(); }
    } finally { u.store.close(); }
  }));

  // ④ card write failure: the store writes the card in the same transaction as the incident mail (by design — see
  //    msg-store «card write failure rolls back the source mail and allows a clean retry»): the post fails visibly, no
  //    half state (no mail without its card) is left, and a clean retry stores mail + card once.
  scenarios.push(await scenario('card-write-failure-visible', true, () => {
    const u = universe(root, 'write-failure');
    try {
      u.store.post({ from: 'CLAUDE-OP', to: 'OP', body: incidentBody(1, 'sig-seed') }, { dedupe: false });
      u.db.exec("CREATE TRIGGER inject_card_failure BEFORE INSERT ON op_proxy_lesson_drafts BEGIN SELECT RAISE(ABORT, 'injected card write failure'); END");
      let error = '';
      try { u.store.post({ from: 'CLAUDE-OP', to: 'OP', body: incidentBody(2, 'sig-fail') }, { dedupe: false }); }
      catch (e) { error = e instanceof Error ? e.message : String(e); }
      const halfState = (u.db.query("SELECT count(*) AS n FROM msg_messages WHERE body LIKE '%sig-fail%'").get() as { n: number }).n;
      u.db.exec('DROP TRIGGER inject_card_failure');
      const retry = u.store.post({ from: 'CLAUDE-OP', to: 'OP', body: incidentBody(2, 'sig-fail') }, { dedupe: false });
      const observed = { error, mailWithoutCard: halfState, retry: `msg:${retry.id}`, retryCards: cardCount(u.db, retry.id) };
      return { observed, pass: /injected card write failure/u.test(error) && halfState === 0 && observed.retryCards === 1 };
    } finally { u.db.close(); u.store.close(); }
  }));

  // ⑤ readback failure: the retro shows it and stays incomplete even when every judgement line is filled.
  scenarios.push(await scenario('readback-failure-visible', true, () => {
    const u = universe(root, 'readback-failure');
    try {
      const now = new Date(Date.now() + 1000);
      const draft = readFileSync(draftRetro(u.dir, 'readback-failure', now, () => { throw new Error('injected readback failure'); }), 'utf8');
      const observed = { shown: draft.includes('- 대행 교훈 측정 실패: injected readback failure'), unfilled: unfilledRetroSections(fillRetro(draft, 1, '격리 점검 완료')).length };
      return { observed, pass: observed.shown && observed.unfilled === 1 };
    } finally { u.db.close(); u.store.close(); }
  }));

  // ⑥ restart: a fresh process view of the same store and retro file keeps the card and the retro.
  scenarios.push(await scenario('restart-keeps-card-and-retro', true, () => {
    const u = universe(root, 'restart');
    const incident = u.store.post({ from: 'CLAUDE-OP', to: 'OP', body: incidentBody(1, 'sig-restart') }, { dedupe: false });
    const now = new Date(Date.now() + 1000);
    const file = draftRetro(u.dir, 'restart', now, n => proxyLessonReport(u.db, n));
    u.db.close(); u.store.close();
    const db = new Database(u.path);
    try {
      const observed = { cards: cardCount(db, incident.id), retroKept: readFileSync(file, 'utf8').includes(`대행 교훈 msg:${incident.id}`) };
      return { observed, pass: observed.cards === 1 && observed.retroKept };
    } finally { db.close(); }
  }));

  // ⑦ edge: a large incident body still yields one card and a report line.
  scenarios.push(await scenario('large-incident-edge', false, () => {
    const u = universe(root, 'large');
    try {
      const incident = u.store.post({ from: 'CLAUDE-OP', to: 'OP', body: incidentBody(1, 'sig-large', `\n${'긴 회고 입력 '.repeat(2000)}`) }, { dedupe: false });
      const report = proxyLessonReport(u.db, new Date(Date.now() + 1000));
      const observed = { bodyChars: (u.db.query('SELECT length(body) AS n FROM msg_messages WHERE id=?').get(incident.id) as { n: number }).n, cards: cardCount(u.db, incident.id), reportLine: report.some(l => l.includes(`msg:${incident.id}`)) };
      return { observed, pass: observed.cards === 1 && observed.reportLine };
    } finally { u.db.close(); u.store.close(); }
  }));

  return { universe: 'test', at: (opts.now ?? new Date()).toISOString(), root, pass: scenarios.every(s => s.pass), scenarios };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const universeArg = args.includes('--universe') ? args[args.indexOf('--universe') + 1] : undefined;
  if (universeArg !== 'test' || !args.includes('--synthetic-receipt')) {
    console.error('usage: op-proxy-lesson-receipt --universe test --synthetic-receipt   (test universe only)');
    process.exit(2);
  }
  const receipt = await runLessonLoopReceipt();
  console.log(JSON.stringify(receipt, null, 2));
  process.exit(receipt.pass ? 0 : 1);
}
