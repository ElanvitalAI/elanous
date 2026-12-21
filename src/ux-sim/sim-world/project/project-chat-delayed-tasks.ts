// PROJECT-CHAT-DELAYED-TASKS (대표 12-08 예행 3 D10 · 촬영 막힘) — «지연된 과제 보여줘» in a project chat answers from the
// project's spreadsheets, the same way every time, and shows the rows as a sheet widget.
//
// Red before the fix (measured on the r3 rehearsal index): the turn's passages for «지연된 과제 보여줘» were the context index, a
// milestone note and three one-line sheets (안내 · 주간로그) — none had the 상태 column — because «지연된» never matched «지연»;
// and the chat had no tool that reads a project .xlsx (Read refuses binary), so the model spent four steps on tool discovery
// and W5-G answered «cannot tell». Green: (1) retrieval × 5 carries all three 과제 sheets + the project_read hint, (2)
// project_read «지연» returns exactly the three delayed rows (status cell 지연, not an at-risk row that mentions 지연) as one
// sheet with a Source column, (3) W5-G counts project_read as a content read, (4) the same workbook opened again from
// outputs/ (newest of two runs first) filters to one division. Edges: a 3000-row sheet (capped, flagged), Korean search
// inside the widget, empty cells, a file outside the project refused.

import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { filterOrder, mcpResultSheets, sheetFromText } from '../../../../apps/pwa/src/lib/rich-widgets.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { isNoContentReadTurnForTest, streamLLMWithTools } from '../../../llm.js';
import type { LLMMessage, LLMProvider, LLMStreamEvent } from '../../../llm/types.js';
import { getProjectContextReceptor } from '../../../project/project-context.js';
import { getProjectKnowledge } from '../../../project/project-knowledge.js';
import { withProjectRelations } from '../../../project/project-relations-tool.js';
import { ProjectStore } from '../../../project/project-store.js';
import { createSession } from '../../../session/index.js';
import { PROJECT_READ_HINT, resolveSessionProjectKnowledge } from '../../../project/session-context.js';
import type { SimWorldScenario } from '../types.js';

const HEADER = ['과제ID', '과제명', '사업부', '책임자', '계획종료일', '예상종료일', '진척률(%)', '상태', '선행과제ID', '이번주 이슈'];
const DIVISIONS: Record<string, string[][]> = {
  'robotics-rnd-tasks.xlsx': [
    ['RB-A', '감속기 설계(가상)', '로봇사업부', '책임 자(가상)', '2027-01-31', '2027-01-31', '77', '정상', '', '내구 시험 통과'],
    ['RB-B', '제어기 v2(가상)', '로봇사업부', '책임 차(가상)', '2026-12-15', '2027-01-12', '61', '지연', '', '엔코더 칩 납기 6주 지연'],
    ['RB-C', '모바일 매니퓰레이터(가상)', '로봇사업부', '책임 카(가상)', '2027-02-28', '2027-03-21', '30', '주의', 'RB-B', ''],
  ],
  'ai-rnd-tasks.xlsx': [
    ['AI-B', '행동 모델(가상)', 'AI사업부', '책임 바(가상)', '2027-01-31', '2027-02-10', '50', '주의', '', ''],
    ['AI-C', '이상탐지 모델(가상)', 'AI사업부', '책임 사(가상)', '2027-01-10', '2027-02-07', '35', '지연', 'RB-B', '학습 데이터 수집 중단'],
  ],
  'physical-ai-rnd-tasks.xlsx': [
    ['PA-B', '전이 학습(가상)', '피지컬AI사업부', '책임 나(가상)', '2027-01-31', '2027-02-14', '55', '주의', 'AI-B', '체크포인트 수령 1주 지연 예상'],
    ['PA-C', '피킹 셀 실증(가상)', '피지컬AI사업부', '책임 다(가상)', '2026-12-31', '2027-01-21', '48', '지연', 'RB-B', '셀 통합 시험 중단'],
  ],
};

function workbook(rows: string[][], extra = true): Buffer {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([HEADER, ...rows]), '과제');
  if (extra) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['일자', '과제ID', '내용'], ['2026-12-01', rows[0]![0]!, '주간 점검']]), '주간로그');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['안내', ''], ['가상 데이터', ''], ['기준일', '2026-12-07']]), '안내');
  }
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

type Check = { name: string; ok: boolean; detail?: unknown };

export async function runProjectDelayedTasks(root: string, edgeCases: boolean): Promise<Check[]> {
  const previousConfig = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  const saved = { state: process.env.ELANOUS_STATE_DIR, session: process.env.ELANOUS_SESSION_ROOT };
  const projectFolder = join(root, 'fictional-rnd');
  const context = join(projectFolder, 'context');
  mkdirSync(join(context, 'rnd'), { recursive: true });
  mkdirSync(join(context, 'meetings'), { recursive: true });
  setElanousConfigDir(join(root, 'config'));
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  const checks: Check[] = [];
  const check = (name: string, pass: boolean, detail?: unknown) => checks.push({ name, ok: pass, ...(pass ? {} : { detail }) });
  const knowledge = getProjectKnowledge();
  try {
    for (const [file, rows] of Object.entries(DIVISIONS)) writeFileSync(join(context, 'rnd', file), workbook(rows));
    writeFileSync(join(context, 'CONTEXT-INDEX.md'), '# 프로젝트 맥락 (가상)\n\n세 사업부의 R&D 과제를 관리한다. 시트 «과제» · «주간로그» · «안내».\n'
      + '시트 열: 과제ID · 과제명 · 사업부 · 책임자 · 상태(정상/주의/지연).\n'.repeat(6));
    writeFileSync(join(context, 'meetings', 'weekly.md'), '# 주간 R&D 회의 (가상)\n\n- RB-B 부품 문제로 과제 일정 재검토\n');
    const project = new ProjectStore().create({ name: '가상 R&D', primaryFolder: projectFolder });
    await getProjectContextReceptor().prepare(project.id);
    const session = createSession({ title: 'Fictional R&D', origin: 'pwa', projectId: project.id }, join(root, 'sessions'));

    // 1 · the same question five times — the same passages every time (all three 과제 sheets) and the read hint.
    const blocks = Array.from({ length: 5 }, () => resolveSessionProjectKnowledge(session.id, '지연된 과제 보여줘') ?? '');
    const sheetsCited = blocks.map((b) => ['robotics-rnd-tasks.xlsx · sheet 과제', 'ai-rnd-tasks.xlsx · sheet 과제', 'physical-ai-rnd-tasks.xlsx · sheet 과제']
      .every((label) => b.includes(label)));
    check('5/5 turns carry the three 과제 sheets (상태 column) for «지연된 과제 보여줘»', sheetsCited.every(Boolean), sheetsCited);
    check('5/5 turns name project_read after the passages', blocks.every((b) => b.endsWith(PROJECT_READ_HINT)));
    check('the five turns are identical', new Set(blocks).size === 1);

    // 2 · project_read «지연» — the three delayed rows, one sheet with a Source column.
    const tool = withProjectRelations({ kind: 'readonly', specs: [], async dispatch() { throw new Error('Unexpected tool'); } }, project.id);
    const names = tool.specs.map((s) => s.name);
    check('the project chat exposes project_read before project_relations', names.indexOf('project_read') === 0 && names.includes('project_relations'), names);
    const read = (args: Record<string, unknown>) => tool.dispatch('project_read', args,
      { cwd: projectFolder, signal: new AbortController().signal }) as Promise<{ rows: number; mode: string; content: unknown[] }>;
    const delayed = await read({ query: '지연' });
    const [sheet] = mcpResultSheets(delayed);
    const parsed = sheet ? sheetFromText(sheet.text, sheet.source) : null;
    const ids = parsed?.rows.map((r) => r[1]).sort() ?? [];
    check('project_read «지연» = exactly PA-C · AI-C · RB-B (status cell, not the at-risk PA-B issue text)', delayed.mode === 'exact'
      && JSON.stringify(ids) === JSON.stringify(['AI-C', 'PA-C', 'RB-B']), { mode: delayed.mode, ids });
    check('the rows come as one sheet widget whose first column cites file · sheet · row', parsed?.columns[0]?.name === 'Source'
      && (parsed?.rows ?? []).every((r) => /^[a-z-]+\.xlsx · 과제 · row \d+$/.test(r[0] ?? '')), parsed?.rows.map((r) => r[0]));
    // widget search (Korean) inside the sheet: «로봇» narrows to RB-B.
    const robot = parsed ? filterOrder(parsed, '로봇', null).map((i) => parsed.rows[i]![1]) : [];
    check('Korean search in the sheet widget narrows «로봇» to RB-B', JSON.stringify(robot) === JSON.stringify(['RB-B']), robot);
    const [single] = mcpResultSheets(await read({ file: 'context/rnd/robotics-rnd-tasks.xlsx', query: '지연' }));
    const singleRows = single ? sheetFromText(single.text, single.source)!.rows.map((r) => r[0]) : [];
    check('one file still cites file · sheet · row', JSON.stringify(singleRows) === JSON.stringify(['robotics-rnd-tasks.xlsx · 과제 · row 3']), singleRows);
    const impossible = await read({ query: '지연 존재하지않는사업부' });
    check('a condition nothing meets returns no rows (not every delayed row)', impossible.rows === 0, impossible.rows);
    const [mixed] = mcpResultSheets(await read({ query: '지연 로봇' }));
    const mixedIds = mixed ? sheetFromText(mixed.text, mixed.source)!.rows.map((r) => r[1]) : [];
    check('«지연 로봇» = status exactly 지연 AND division contains 로봇 (not the at-risk row whose issue mentions 지연)',
      JSON.stringify(mixedIds) === JSON.stringify(['RB-B']), mixedIds);
    const loose = await read({ query: '지연된 과제' });
    check('«지연된 과제» (an ending, a subject word) reads the same three rows', loose.rows === 3, loose.rows);

    // 2b · the chat loop: passages block + project tool surface → a scripted model that only follows what it is shown (the
    // project_read hint in the prompt and the tool in its tool list; otherwise it says «cannot tell», the r3 answer) → the
    // real tool loop dispatches project_read → the answer names exactly the delayed rows. Five turns, five same answers.
    const answers: string[] = [];
    const called: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      let step = 0;
      const provider = {
        name: 'openrouter', defaultModel: 'openrouter/fictional-scripted', available: () => true,
        async *streamChat(messages: LLMMessage[], opts?: { tools?: Array<{ name: string }> }): AsyncGenerator<LLMStreamEvent> {
          step += 1;
          const prompt = messages.map((m) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
          const canRead = (opts?.tools ?? []).some((t) => t.name === 'project_read') && prompt.includes('call project_read');
          if (step === 1 && canRead) { yield { type: 'tool_call', id: `c${i}`, name: 'project_read', args: { query: '지연' } } as LLMStreamEvent; return; }
          const ids = [...prompt.matchAll(/[a-z-]+\.xlsx · 과제 · row \d+,([A-Z]+-[A-Z])/g)].map((m) => m[1]!);
          yield { type: 'text', delta: ids.length ? `지연 과제: ${[...new Set(ids)].sort().join(', ')}` : '지연 과제를 특정할 수 없습니다.' } as LLMStreamEvent;
        },
        async *chat() { /* unused */ },
      } as unknown as LLMProvider;
      const block = resolveSessionProjectKnowledge(session.id, '지연된 과제 보여줘') ?? '';
      const answer = await streamLLMWithTools(
        [{ role: 'system', content: block }, { role: 'user', content: '지연된 과제 보여줘' }] as LLMMessage[],
        { onText: () => {}, dispatchTool: async (name, args) => { called.push(name); return tool.dispatch(name, args as Record<string, unknown>,
          { cwd: projectFolder, signal: new AbortController().signal }); } },
        { provider, tools: tool.specs as never },
      );
      answers.push(answer.trim());
    }
    check('chat loop 5/5: project_read at step one, answer = AI-C, PA-C, RB-B', answers.every((a) => a === '지연 과제: AI-C, PA-C, RB-B')
      && called.length === 5 && called.every((n) => n === 'project_read'), { answers, called });

    // 3 · W5-G: a step that reads project files is a content read; tool discovery is not.
    check('W5-G counts project_read / project_relations as content reads', !isNoContentReadTurnForTest([{ name: 'project_read' }])
      && !isNoContentReadTurnForTest([{ name: 'project_relations' }]) && isNoContentReadTurnForTest([{ name: 'ToolSearch' }]));

    // 4 · reopen: the organ's workbook from outputs/, newest run first, filtered to one division.
    const runs = ['weekly-rnd-rollup-old', 'weekly-rnd-rollup-new'];
    runs.forEach((run, i) => {
      mkdirSync(join(projectFolder, 'outputs', run), { recursive: true });
      const file = join(projectFolder, 'outputs', run, 'rnd.rollup.xlsx');
      writeFileSync(file, workbook(Object.values(DIVISIONS).flat(), false));
      const t = new Date(Date.UTC(2026, 11, 1 + i * 7)); utimesSync(file, t, t);
    });
    const listing = await read({});
    const [list] = mcpResultSheets(listing);
    const listed = list ? sheetFromText(list.text, list.source)!.rows.map((r) => r[0]) : [];
    check('the file list shows outputs first, the newest run of the same workbook first',
      listed[0] === 'outputs/weekly-rnd-rollup-new/rnd.rollup.xlsx' && listed[1] === 'outputs/weekly-rnd-rollup-old/rnd.rollup.xlsx', listed.slice(0, 3));
    const reopened = await read({ file: 'outputs/weekly-rnd-rollup-new/rnd.rollup.xlsx', query: '로봇사업부' });
    const [again] = mcpResultSheets(reopened);
    const againIds = again ? sheetFromText(again.text, again.source)!.rows.map((r) => r[1]) : [];
    check('«그 XLSX 에서 로봇사업부 행만» reopens the output and filters it', JSON.stringify(againIds) === JSON.stringify(['RB-A', 'RB-B', 'RB-C']), againIds);
    const sources = await read({ query: '지연' });
    check('a plain question never reads outputs/ (no duplicate rows from a report copy)', sources.rows === 3, sources.rows);

    if (edgeCases) {
      // big sheet: capped at read_max_rows and flagged.
      const big = Array.from({ length: 3000 }, (_, i) => [`BIG-${i}`, `과제 ${i}`, '빅사업부', '', '', '', '0', i % 2 ? '정상' : '지연', '', '']);
      writeFileSync(join(context, 'rnd', 'big.xlsx'), workbook(big, false));
      const capped = await read({ file: 'context/rnd/big.xlsx' });
      const text = JSON.stringify(capped);
      check('a 3000-row sheet comes back capped at the policy row limit, flagged', capped.rows === knowledge.policy.readMaxRows
        && text.includes('Only the first') && (capped as { omittedRows?: number }).omittedRows === 3000 - knowledge.policy.readMaxRows, capped.rows);
      const both = await read({ query: '사업부' }) as { rows: number; omittedRows?: number };
      check('rows left out across tables are counted, never silent', both.rows === knowledge.policy.readMaxRows && (both.omittedRows ?? 0) > 0, both);
      // empty cells keep their columns.
      const [bigSheet] = mcpResultSheets(await read({ file: 'context/rnd/big.xlsx', query: '지연' }));
      const bigParsed = bigSheet ? sheetFromText(bigSheet.text, bigSheet.source) : null;
      check('empty cells keep the column count', (bigParsed?.rows ?? []).every((r) => r.length === HEADER.length + 1) && (bigParsed?.rows.length ?? 0) > 0);
      // a link to a file outside the project is not walked by a plain search.
      const outside = join(root, 'outside-secret');
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(outside, 'secret.txt'), '지연 비밀 메모\n');
      symlinkSync(join(outside, 'secret.txt'), join(context, 'linked.txt'));
      symlinkSync(outside, join(context, 'linked-dir'));
      const linkRead = JSON.stringify(await read({ query: '비밀' }));
      check('links leading outside the project are not read', !linkRead.includes('비밀 메모'), linkRead.slice(0, 200));
      // blank rows keep real row numbers.
      const gap = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(gap, XLSX.utils.aoa_to_sheet([HEADER, ['GAP-A', 'a', '갭사업부', '', '', '', '1', '정상', '', ''], [], ['GAP-B', 'b', '갭사업부', '', '', '', '2', '지연', '', '']]), '과제');
      writeFileSync(join(context, 'rnd', 'gap.xlsx'), XLSX.write(gap, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
      const [gapSheet] = mcpResultSheets(await read({ file: 'context/rnd/gap.xlsx', query: '지연' }));
      const gapSource = gapSheet ? sheetFromText(gapSheet.text, gapSheet.source)!.rows[0]?.[0] : null;
      check('a blank row in the middle keeps the real row number', gapSource === 'gap.xlsx · 과제 · row 4', gapSource);
      // outside the project: refused.
      let refused = '';
      try { await read({ file: '../../etc/hosts' }); } catch (error) { refused = error instanceof Error ? error.message : String(error); }
      check('a file outside the project is refused', /No such project file|Not a file of this project/.test(refused), refused);
      let missing = '';
      try { await read({ file: 'outputs/weekly-rnd-rollup-gone/rnd.rollup.xlsx' }); } catch (error) { missing = error instanceof Error ? error.message : String(error); }
      check('a deleted output reads as missing (no guess)', missing.startsWith('No such project file'), missing);
      // a headerless sheet keeps its first row (the only match)
      const bare = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(bare, XLSX.utils.aoa_to_sheet([['NH-1', '헤더없음 유일행', '2026-12-01'], ['NH-2', '보통', '2026-12-02']]), 'Sheet1');
      writeFileSync(join(context, 'rnd', 'bare.xlsx'), XLSX.write(bare, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
      const [bareSheet] = mcpResultSheets(await read({ file: 'context/rnd/bare.xlsx', query: '헤더없음' }));
      const bareRows = bareSheet ? sheetFromText(bareSheet.text, bareSheet.source)!.rows.map((r) => [r[0], r[1]]) : [];
      const plain = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(plain, XLSX.utils.aoa_to_sheet([['RB-A', '정상'], ['RB-B', '지연']]), 'Sheet1');
      writeFileSync(join(context, 'rnd', 'plain.xlsx'), XLSX.write(plain, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
      const [plainSheet] = mcpResultSheets(await read({ file: 'context/rnd/plain.xlsx', query: '정상' }));
      const plainRows = plainSheet ? sheetFromText(plainSheet.text, plainSheet.source)!.rows.map((r) => r[0]) : [];
      const [plainWhole] = mcpResultSheets(await read({ file: 'context/rnd/plain.xlsx' }));
      const plainParsed = plainWhole ? sheetFromText(plainWhole.text, plainWhole.source) : null;
      const whole = [...(plainParsed?.columns.map((c) => c.name) ?? []), ...(plainParsed?.rows.flat() ?? [])];
      check('a whole read of a lone headerless sheet keeps row 1 on screen (as the column names)', whole.includes('RB-A') && whole.includes('RB-B'), whole);
      check('a label-only first row of a headerless sheet still answers as data', JSON.stringify(plainRows) === JSON.stringify(['plain.xlsx · Sheet1 · row 1']), plainRows);
      check('a headerless sheet keeps its first data row', JSON.stringify(bareRows) === JSON.stringify([['bare.xlsx · Sheet1 · row 1', 'NH-1']]), bareRows);
      // a long document: lines past the cap are disclosed
      writeFileSync(join(context, 'long.md'), Array.from({ length: 2500 }, (_, i) => `- 메모 ${i} 지연 없음`).join('\n'));
      const longRead = await read({ file: 'context/long.md', query: '메모' }) as { omittedLines?: number };
      check('document lines past the cap are disclosed', (longRead.omittedLines ?? 0) === 2500 - knowledge.policy.readMaxRows, longRead.omittedLines);
      // the newest output sorts last by name and lies beyond the file cap — it is still listed first
      const crowd = join(projectFolder, 'outputs', 'aaa-crowd');
      mkdirSync(crowd, { recursive: true });
      for (let i = 0; i < knowledge.policy.readMaxFiles + 5; i += 1) {
        const f = join(crowd, `old-${String(i).padStart(4, '0')}.md`); writeFileSync(f, 'old\n');
        const t = new Date(Date.UTC(2026, 10, 1)); utimesSync(f, t, t);
      }
      mkdirSync(join(projectFolder, 'outputs', 'zzz-latest'), { recursive: true });
      writeFileSync(join(projectFolder, 'outputs', 'zzz-latest', 'rnd.rollup.xlsx'), workbook(Object.values(DIVISIONS).flat(), false));
      const crowded = await read({ scope: 'outputs' }) as unknown as { files: string[]; omittedFiles?: number };
      check('the newest output beyond the file cap is listed first, the rest disclosed',
        crowded.files[0] === 'outputs/zzz-latest/rnd.rollup.xlsx' && (crowded.omittedFiles ?? 0) > 0, { first: crowded.files[0], omitted: crowded.omittedFiles });
      const onlySources = await read({ scope: 'sources' }) as unknown as { files: string[] };
      check('a listing with scope sources shows no outputs', onlySources.files.length > 0 && onlySources.files.every((f) => !f.startsWith('outputs/')));
      // an unrelated exact «로봇» cell in another table's column leaves «지연 로봇» = RB-B
      const other = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(other, XLSX.utils.aoa_to_sheet([['구분', '메모'], ['로봇', '참고'], ['AI', '참고']]), '분류');
      writeFileSync(join(context, 'rnd', 'other.xlsx'), XLSX.write(other, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
      const [mixed2] = mcpResultSheets(await read({ query: '지연 로봇' }));
      const mixed2Ids = mixed2 ? sheetFromText(mixed2.text, mixed2.source)!.rows.map((r) => r[1]) : [];
      check('an unrelated exact «로봇» cell elsewhere does not drop the delayed robotics row', mixed2Ids.includes('RB-B') && !mixed2Ids.includes('RB-C'), mixed2Ids);
      const none = await read({ query: '존재하지않는단어' });
      check('nothing matched says so', none.rows === 0 && JSON.stringify(none).includes('Nothing in the project files matched'));
    }
    return checks;
  } finally {
    knowledge.close();
    if (previousConfig) setElanousConfigDir(previousConfig, previousSource); else resetElanousConfigDir();
    for (const [key, value] of [['ELANOUS_STATE_DIR', saved.state], ['ELANOUS_SESSION_ROOT', saved.session]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [false, true].map((edgeCases) => ({
  id: edgeCases ? 'project-chat-delayed-tasks-edge' : 'project-chat-delayed-tasks',
  title: edgeCases ? 'Delayed-task rows: big sheet, empty cells, outside path, deleted output, no match'
    : '«지연된 과제 보여줘» answers from the project sheets 5/5 and reopens the output workbook',
  async run(ctx) {
    const checks = await runProjectDelayedTasks(ctx.universeRoot, edgeCases);
    for (const c of checks) ctx.recorder.event('project.delayed-tasks.check', c);
    const failed = checks.filter((c) => !c.ok);
    return failed.length === 0 ? { ok: true } : { ok: false, diff: failed.map((c) => `${c.name}: ${JSON.stringify(c.detail)}`).join('\n') };
  },
}));
