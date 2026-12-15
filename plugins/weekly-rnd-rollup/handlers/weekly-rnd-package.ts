import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import * as XLSX from 'xlsx';

type Facts = Record<string, number | string>;
export type Part = { id: string; path: string; facts: Facts };
type Context = {
  part: { role: string; upstream?: Part[] };
  projectRoot: string;
  workdir: { runDir: string };
  elan: string;
  template: string;
  attempt: number;
};
type Task = { cells: Record<string, string | number | boolean>; source: string; asOf?: string };

const divisions = ['physical-ai', 'ai', 'robotics'];
const divisionId = (role: string) => `rnd.division.${role}`;
const delayed = ({ cells }: Task) => cells['상태'] === '지연';
const atRisk = ({ cells }: Task) => cells['상태'] === '주의';
const number = (task: Task, column: string) => {
  const raw = task.cells[column];
  const value = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
  if (!Number.isFinite(value)) throw new Error(`${task.source}: invalid ${column}`);
  return value;
};
const totals = (tasks: Task[]) => ({
  task_count: tasks.length,
  delayed_count: tasks.filter(delayed).length,
  at_risk_count: tasks.filter(atRisk).length,
  budget_total: tasks.reduce((total, task) => total + number(task, '예산(백만원)'), 0),
  spent_total: tasks.reduce((total, task) => total + number(task, '집행(백만원)'), 0),
});

function date(task: Task, column: string): string {
  const raw = task.cells[column];
  const serial = typeof raw === 'number' ? XLSX.SSF.parse_date_code(raw) : null;
  const value = serial ? new Date(Date.UTC(serial.y, serial.m - 1, serial.d)) : new Date(String(raw));
  if (!Number.isFinite(value.getTime())) throw new Error(`${task.source}: invalid ${column}`);
  return value.toISOString().slice(0, 10);
}

/** The project's context folder. The CLI passes the project root (…/context exists under it); the chat convene door passes the
 *  context folder itself — accept both so the same pack works from either door. */
function contextDir(projectRoot: string): string {
  return existsSync(join(projectRoot, 'context')) ? join(projectRoot, 'context') : projectRoot;
}

function governmentMilestones(projectRoot: string) {
  const context = contextDir(projectRoot);
  return [...new Bun.Glob('gov/national-project-*.md').scanSync({ cwd: context })].sort().flatMap(file => {
    const lines = readFileSync(join(context, file), 'utf8').split(/\r?\n/u);
    const header = lines.findIndex(line => /^\|\s*ID\s*\|\s*마일스톤\s*\|\s*기한\s*\|\s*연계 과제\s*\|/u.test(line));
    if (header < 0) return [];
    const milestones = [];
    for (const line of lines.slice(header + 2)) {
      if (!line.startsWith('|')) break;
      const [, id, , deadline, links] = line.split('|').map(cell => cell.trim());
      if (id && deadline && links) milestones.push({ id, deadline, links: links.split(',').map(link => link.trim()), source: `context/${file}` });
    }
    return milestones;
  });
}

export type Delay = {
  id: string; cause: string; source: string; downstream: string[]; atRisk?: boolean;
  plannedEnd: string; expectedEnd: string; asOf?: string; slipDays: number;
  milestones?: { id: string; deadline: string; source: string }[];
};

export type Decision = {
  id: string; background: string; options: string[]; recommendation: string | null; deadline: string; source: string;
};

async function renderPdf(markdown: string) {
  const typst = typstExecutable();
  if (!existsSync(typst)) throw new Error('Typst executable missing');
  const signal = AbortSignal.timeout(25_000);
  const fonts = Bun.spawn([typst, 'fonts'], { stdout: 'pipe', stderr: 'ignore', signal });
  const [fontList, fontStatus] = await Promise.all([new Response(fonts.stdout).text(), fonts.exited]);
  if (fontStatus !== 0) throw new Error('Typst could not list fonts');
  if (!/^(NanumGothic|Nanum Gothic|Apple SD Gothic Neo|Noto Sans CJK KR)\r?$/m.test(fontList)) {
    throw new Error('Typst has no supported Korean font');
  }

  const directory = await mkdtemp(join(tmpdir(), 'elanous-weekly-rnd-pdf-'));
  try {
    const input = join(directory, 'report.typ');
    const output = join(directory, 'report.pdf');
    await writeFile(input, reportTypst('', markdown, false), { mode: 0o600 });
    const child = compileReportTypst(typst, directory, input, output, signal);
    const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    if (status !== 0) throw new Error(stderr.trim() || `Typst exited with status ${status}`);

    const pdf = await readFile(output);
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: new Uint8Array(pdf) });
    try {
      const { total: pages, text } = await parser.getText();
      if (pages !== 1) throw new Error(`Expected 1 PDF page, got ${pages}`);
      const hangul = new Set(markdown.match(/\p{Script=Hangul}/gu));
      if (text.includes('�') || [...hangul].some(glyph => !text.includes(glyph))) {
        throw new Error('PDF contains missing or broken glyphs');
      }
      return { pdf, pages };
    } finally {
      await parser.destroy();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function run({ input, nodeId, outputs, renderBookforge }: {
  input: unknown; nodeId: string; outputs: Readonly<Record<string, unknown>>; renderBookforge?: RenderBookforge;
}) {
  const { part, projectRoot, workdir, elan, template, attempt } = (input as { context: Context }).context;
  const { role, upstream = [] } = part;
  const dir = join(workdir.runDir, 'bodies', `package-${attempt}`, 'artifacts');
  if (nodeId === 'autopsy') return { ok: true, outcome: 'fail', result: outputs.verify ?? outputs['ko-book'] ?? outputs['render-pdf'] ?? outputs.compute };
  if (nodeId === 'verify') {
    const files = ['compute', 'render-pdf', 'ko-book'].flatMap(node =>
      (outputs[node] as { result?: { files?: string[] } } | undefined)?.result?.files ?? []);
    const ok = files.length > 0 && files.every(file => {
      const envelope = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      const content = readFileSync(join(dir, basename(envelope.path)));
      if (envelope.id !== 'rnd.rollup') return content.length > 0;
      try {
        const sheet = XLSX.read(content).Sheets['과제'];
        if (!sheet) return false;
        const rows = XLSX.utils.sheet_to_json<Task['cells']>(sheet);
        const summary = rows.at(-1);
        // the cells must agree with the independent division collectors (their own source reads), not only with this envelope
        const collected = divisions.map(division => upstream.find(p => p.id === divisionId(division))?.facts).filter(Boolean) as Facts[];
        const sum = (key: string) => collected.reduce((total, facts) => total + Number(facts[key]), 0);
        // amounts are summed in a different order per division — compare within the organ's budget tolerance, counts exactly
        const near = (cell: unknown, total: number) => typeof cell === 'number' && Math.abs(cell - total) <= 1e-6;
        const agrees = collected.length > 0 && rows.length - 1 === sum('task_count')
          && summary?.['Task count'] === sum('task_count') && summary['Delayed'] === sum('delayed_count')
          && summary['At risk'] === sum('at_risk_count')
          && near(summary['예산(백만원)'], sum('budget_total')) && near(summary['집행(백만원)'], sum('spent_total'));
        return agrees && summary?.['과제ID'] === 'Totals'
          && summary['Task count'] === envelope.facts?.task_count
          && summary['Delayed'] === envelope.facts?.delayed_count
          && summary['At risk'] === envelope.facts?.at_risk_count
          && near(summary['예산(백만원)'], Number(envelope.facts?.budget_total))
          && near(summary['집행(백만원)'], Number(envelope.facts?.spent_total))
          && ['Task count', 'Delayed', 'At risk', '예산(백만원)', '집행(백만원)']
            .every(column => typeof summary[column] === 'number' && Number.isFinite(summary[column]));
      } catch {
        return false;
      }
    });
    return { ok: true, outcome: ok ? 'ok' : 'fail' };
  }
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  function publish(id: string, path: string, facts: Facts, content: string | Uint8Array) {
    writeFileSync(join(dir, path), content);
    const filename = `${id}.artifact.json`;
    writeFileSync(join(dir, filename), JSON.stringify({
      apiVersion: 'elanous/elan-artifact@1', id, title: id, path,
      kind: path.endsWith('.xlsx') ? 'sheet' : 'doc', producedBy: { elan, template, role }, version: 1, facts,
    }));
    files.push(filename);
  }
  try {
    if (nodeId === 'render-pdf') {
      if (role !== 'report-writer') return { ok: true, outcome: 'ok' };
      const report = join(dir, 'rnd.report.artifact.json');
      const envelope = JSON.parse(readFileSync(report, 'utf8'));
      const filename = 'rnd.report.pdf';
      const markdownPath = join(dir, 'rnd.report.md');
      const pendingPrefix = '\n\nPDF pending: ';
      const previous = readFileSync(markdownPath, 'utf8');
      const pendingNote = `${pendingPrefix}${envelope.facts.pdf_error}\n`;
      const markdown = envelope.facts.pdf_error && previous.endsWith(pendingNote)
        ? previous.slice(0, -pendingNote.length) : previous;
      try {
        const { pdf, pages } = await renderPdf(markdown);
        publish('rnd.pdf', filename, { pages, $filename: filename }, pdf);
        envelope.facts.pdf_status = 'present';
        delete envelope.facts.pdf_error;
      } catch (error) {
        rmSync(join(dir, 'rnd.pdf.artifact.json'), { force: true });
        rmSync(join(dir, filename), { force: true });
        envelope.facts.pdf_status = 'pending';
        envelope.facts.pdf_error = (error instanceof Error ? error.message : String(error)).split(/\r?\n/u)[0];
      }
      writeFileSync(markdownPath, envelope.facts.pdf_error
        ? `${markdown.trimEnd()}${pendingPrefix}${envelope.facts.pdf_error}\n` : markdown);
      writeFileSync(report, JSON.stringify(envelope));
    } else if (nodeId === 'ko-book') {
      if (role !== 'report-writer') return { ok: true, outcome: 'ok' };
      const report = join(dir, 'rnd.report.artifact.json');
      const envelope = JSON.parse(readFileSync(report, 'utf8'));
      const filename = 'rnd.report.ko.pdf';
      rmSync(join(dir, filename + '.artifact.json'), { force: true });
      rmSync(join(dir, filename), { force: true });
      try {
        const result = await renderKoBook(upstream, dir, renderBookforge ?? (() => { throw new Error('Bookforge 도구 연결 없음'); }));
        if (!result.ok || !result.qc_pass || !result.pdf || !result.gate_report)
          throw new Error(result.why ?? 'Bookforge QC PASS 영수증 또는 PDF 누락');
        if (JSON.parse(readFileSync(result.gate_report, 'utf8')).pass !== true)
          throw new Error('Bookforge QC 보고서가 PASS가 아닙니다');
        const pdf = readFileSync(result.pdf);
        if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Bookforge PDF 파일이 유효하지 않습니다');
        publish(filename, filename, { pages: result.pages, qc_pass: 1, $filename: filename }, pdf);
        envelope.facts.ko_pdf_qc = 1;
      } catch (error) {
        envelope.facts.ko_pdf_qc = error instanceof Error ? error.message : String(error);
      }
      writeFileSync(report, JSON.stringify(envelope));
    } else if (divisions.includes(role)) {
      const source = `context/rnd/${role}-rnd-tasks.xlsx`;
      let content: Buffer;
      try { content = readFileSync(join(contextDir(projectRoot), source.replace(/^context\//u, ''))); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        publish(`rnd.gap-${role}`, `${role}-gap.md`, { status: 'missing' }, `Missing workbook: ${source}\n`);
        return { ok: true, outcome: 'ok', result: { files } };
      }
      const { Sheets } = XLSX.read(content);
      const sheet = Sheets['과제'];
      const guide = Sheets['안내'];
      const reference = guide && XLSX.utils.sheet_to_json<[string, string | number]>(guide, { header: 1 })
        .find(([label]) => label === '기준일')?.[1];
      const asOf = reference === undefined ? undefined : date({ cells: { 기준일: reference }, source }, '기준일');
      if (!sheet) throw new Error(`${source}: missing 과제 sheet`);
      const tasks = XLSX.utils.sheet_to_json<Task['cells'] & { __rowNum__: number }>(sheet).map(row => ({
        cells: row, asOf, source: `${source}#과제!${row.__rowNum__ + 1}`,
      }));
      const ids = tasks.map(task => String(task.cells['과제ID'] ?? '').trim());
      if (ids.includes('') || new Set(ids).size !== ids.length) throw new Error(`${source}: missing or duplicate task ID`);
      publish(divisionId(role), `${role}.json`, totals(tasks), JSON.stringify(tasks));
    } else if (role === 'rollup' || role === 'delay-judge') {
      const tasks: Task[] = divisions.flatMap(division => {
        const artifact = upstream.find(p => p.id === divisionId(division));
        return artifact ? JSON.parse(readFileSync(artifact.path, 'utf8')) as Task[] : [];
      });
      const idOf = (task: Task) => String(task.cells['과제ID']).trim();
      const ids = tasks.map(idOf);
      if (new Set(ids).size !== ids.length) throw new Error('Duplicate task ID across divisions');
      if (role === 'rollup') {
        const facts = totals(tasks);
        const sheet = XLSX.utils.json_to_sheet([
          ...tasks.map(task => ({ ...task.cells, Source: task.source })),
          { 과제ID: 'Totals', '예산(백만원)': facts.budget_total, '집행(백만원)': facts.spent_total,
            'Task count': facts.task_count, 'Delayed': facts.delayed_count, 'At risk': facts.at_risk_count },
        ]);
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, sheet, '과제');
        publish('rnd.rollup', 'rnd.rollup.xlsx', facts, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
      } else {
        const downstream = new Map<string, string[]>();
        for (const task of tasks) {
          for (const predecessor of String(task.cells['선행과제ID'] ?? '').split(',').map(id => id.trim()).filter(Boolean)) {
            const dependents = downstream.get(predecessor) ?? [];
            if (!dependents.includes(idOf(task))) dependents.push(idOf(task));
            downstream.set(predecessor, dependents);
          }
        }
        const milestones = governmentMilestones(projectRoot);
        const delays = tasks.filter(task => delayed(task) || atRisk(task)).map(task => {
          const id = idOf(task);
          const affected = new Set([id]);
          for (const current of affected) {
            for (const dependent of downstream.get(current) ?? []) affected.add(dependent);
          }
          const plannedEnd = date(task, '계획종료일'), expectedEnd = date(task, '예상종료일');
          // An unfinished delayed task cannot recover days already elapsed at the snapshot.
          const forecastEnd = delayed(task) && task.asOf && task.asOf > expectedEnd ? task.asOf : expectedEnd;
          return { id, plannedEnd, expectedEnd, asOf: task.asOf, atRisk: atRisk(task),
            overdue: task.asOf ? plannedEnd < task.asOf : null,
            slipDays: (Date.parse(forecastEnd) - Date.parse(plannedEnd)) / 86_400_000,
            cause: String(task.cells['이번주 이슈'] ?? ''), source: task.source,
            downstream: downstream.get(id) ?? [],
            milestones: milestones.filter(item => item.links.some(link => affected.has(link)))
              .map(({ id, deadline, source }) => ({ id, deadline, source })) };
        });
        const decisions = tasks.filter(task => String(task.cells['결정필요']).trim().toUpperCase() === 'Y').map(task => {
          const proposed = String(task.cells['결정사항'] ?? '').trim();
          const split = proposed.split(' vs ').map(option => option.trim()).filter(Boolean);
          const options = split.length > 1 ? split : [`Approve: ${proposed}`, 'Hold one week'];
          const recommended = String(task.cells['추천안'] ?? '').trim();
          const recommendation = recommended
            // an exact option, or the one option the recorded recommendation starts — two candidates is no recommendation
            ? options.find(option => option === recommended || option === `Approve: ${recommended}`)
              ?? (prefixed => prefixed.length === 1 ? prefixed[0]! : null)(options.filter(option => option.startsWith(recommended)))
            : null;
          return { id: idOf(task), background: [task.cells['과제명'], task.cells['이번주 이슈'], proposed]
            .map(value => String(value ?? '').replace(/\s+/gu, ' ').trim()).filter(Boolean).join('\n'),
            options, recommendation,
            deadline: String(task.cells['결정기한'] ?? '').trim() || date(task, '예상종료일'), source: task.source };
        });
        publish('rnd.delays', 'rnd.delays', {
          delayed_count: delays.filter(task => !task.atRisk).length, at_risk_count: delays.filter(task => task.atRisk).length,
        }, JSON.stringify(delays));
        publish('rnd.decisions', 'rnd.decisions', {}, JSON.stringify(decisions));
      }
    } else if (role === 'report-writer') {
      const partOf = (id: string) => {
        const artifact = upstream.find(part => part.id === id);
        if (!artifact) throw new Error(`Missing upstream artifact: ${id}`);
        return artifact;
      };
      const rollup = partOf('rnd.rollup').facts;
      const delays = JSON.parse(readFileSync(partOf('rnd.delays').path, 'utf8')) as Delay[];
      const decisions = JSON.parse(readFileSync(partOf('rnd.decisions').path, 'utf8')) as { id: string; recommendation: string | null; deadline: string }[];
      const missing = upstream.filter(p => p.id.startsWith('rnd.gap-')).map(p => p.id.slice('rnd.gap-'.length));
      const divisionFacts = divisions.map(division => upstream.find(part => part.id === divisionId(division))?.facts);
      // A rollup repair can run after the report writer; calculate table totals from the source divisions.
      const sum = (key: string) => divisionFacts.reduce((total, facts) => total + Number(facts?.[key] ?? 0), 0);
      const row = (label: string, facts?: Facts) =>
        `| ${label} | ${facts?.task_count ?? '—'} | ${facts?.delayed_count ?? '—'} | ${facts?.budget_total ?? '—'} |`;
      const taskSection = (title: string, tasks: Delay[]) => [
        `## ${title} (${tasks.length})`, ...tasks.map(task =>
          `- ${task.id}: ${task.cause || 'Cause unreported'} (${task.source}) → affects: ${task.downstream.join(', ') || 'None recorded'}`
          + (task.milestones?.length ? ` · Government milestones: ${task.milestones.map(item => `${item.id} (${item.deadline}, ${item.source})`).join(', ')}` : '')),
      ];
      publish('rnd.report', 'rnd.report.md', { pdf_status: 'pending', pdf_tool: 'typst' }, [
        '# Weekly R&D report', '', `Budget and spending in KRW millions · Spent: ${rollup.spent_total}`,
        ...(missing.length ? [`Missing divisions: ${missing.join(', ')}`] : []),
        '', '| Division | Tasks | Delayed | Budget |', '| --- | --- | --- | --- |',
        ...divisions.map((division, index) => row(division, divisionFacts[index])),
        row('Total', { task_count: sum('task_count'), delayed_count: sum('delayed_count'), budget_total: sum('budget_total') }),
        '', ...taskSection('Delayed', delays.filter(task => !task.atRisk)),
        '', ...taskSection('At risk', delays.filter(task => task.atRisk)),
        '', '## Owner decisions', ...decisions.map(item => `- ${item.id}: ${item.recommendation ?? 'No recommendation'} · Due ${item.deadline}`),
        '',
      ].join('\n'));
    } else throw new Error(`Unknown package role: ${role}`);
    return { ok: true, outcome: 'ok', result: { files } };
  } catch (error) {
    return { ok: true, outcome: 'fail', result: { error: error instanceof Error ? error.message : String(error) } };
  }
}

// ── Markdown → PDF through typst (kept in this handler: a pack is installed as one folder, so it carries its own code;
//    src/nexus/api/report-pdf.ts has the same converter for the ReportPdf chat tool — a shared kit is a follow-up). ──
const NON_PRINTING = /[\p{Cf}\u0000-\u0008\u000b-\u001f\u007f]/gu;

function typstString(value: string): string {
  return JSON.stringify(value.replace(NON_PRINTING, ''));
}

function reportTypst(title: string, markdown: string, cover = true): string {
  const blocks = markdown.split(/\r?\n/).map((line, index, lines) => {
    if (!cover && line.trim().startsWith('|')) {
      if (lines[index - 1]?.trim().startsWith('|')) return '';
      const rows: string[][] = [];
      for (let row = index; lines[row]?.trim().startsWith('|'); row++) {
        rows.push(lines[row]!.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/u).map(cell => cell.trim().replaceAll('\\|', '|')));
      }
      const header = rows[0]!;
      if (rows[1]?.length === header.length && rows[1].every(cell => /^:?-{3,}:?$/.test(cell))
          && rows.every(row => row.length === header.length)) {
        const cells = (row: string[]) => row.map(cell => `text(${typstString(cell)})`).join(', ');
        return `#table(columns: (${'1fr, '.repeat(header.length)}), table.header(${cells(header)}), ${rows.slice(2).map(cells).join(', ')})`;
      }
      return rows.map(row => `#block(${typstString(row.join(' | '))})`).join('\n');
    }
    if (!line.trim()) return '';
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) return `#heading(level: ${heading[1]!.length}, ${typstString(heading[2]!)})`;
    const bullet = /^\s*[-*+]\s+(.+)$/.exec(line);
    if (bullet) return `#list(${typstString(bullet[1]!)})`;
    return `#block(${typstString(line)})`;
  });
  return [
    cover ? '#set page(paper: "a4", margin: 24mm)' : '#set page(paper: "a4", margin: 16mm)',
    '#set text(font: ("NanumGothic", "Nanum Gothic", "Apple SD Gothic Neo", "Noto Sans CJK KR", "DejaVu Sans"), size: 11pt)',
    ...(cover ? [`#align(center + horizon, text(size: 26pt, weight: "bold", ${typstString(title)}))`, '#pagebreak()'] : []),
    ...blocks,
  ].join('\n');
}

function typstExecutable(): string {
  return Bun.which('typst', { PATH: process.env.PATH }) ?? join(homedir(), '.local', 'share', 'elanous', 'bin', 'typst');
}

function compileReportTypst(typst: string, directory: string, input: string, output: string, signal: AbortSignal) {
  return Bun.spawn([typst, 'compile', '--root', directory, input, output], {
    stdout: 'ignore', stderr: 'pipe', signal,
  });
}

// ── Korean Bookforge report (one pack folder carries its code · the plugin-only ratchet freezes new plugin code files) ──

const koLabels = [
  ['physical-ai', '피지컬 AI'], ['ai', 'AI'], ['robotics', '로봇'],
] as const;

const md = (value: unknown) => String(value ?? '미기록').replace(/\s+/gu, ' ')
  .replace(/[\\|*_[\]<>#\x60]/gu, '\\$&');

function table(heading: string[], rows: unknown[][]) {
  return [
    heading,
    heading.map(() => '---'),
    ...rows.map(row => row.map(md)),
  ].map(row => '| ' + row.join(' | ') + ' |').join('\n');
}

function chapters(parts: Part[]) {
  function part(id: string) {
    const found = parts.find(item => item.id === id);
    if (!found) throw new Error('누락된 산출물: ' + id);
    return found;
  }

  const rollup = part('rnd.rollup').facts;
  const delays: Delay[] = JSON.parse(readFileSync(part('rnd.delays').path, 'utf8'));
  const decisions: Decision[] = JSON.parse(readFileSync(part('rnd.decisions').path, 'utf8'));
  const counts = '지연 ' + rollup.delayed_count + '건 · 주의 ' + rollup.at_risk_count
    + '건 · 대표 결정 ' + decisions.length + '건';
  const divisionRow = (label: string, facts?: Part['facts']) => [
    label, facts?.task_count, facts?.delayed_count, facts?.at_risk_count, facts?.budget_total,
  ];
  const milestones = delays.flatMap(task => (task.milestones ?? []).map(item => [
    task.id, item.id, item.deadline, item.source,
  ]));

  return [
    {
      title: '이번 주 한눈에', summary: '핵심 숫자와 사업부별 현황',
      body: [
        '::: stat 이번 주 과제\n' + rollup.task_count + '개\n' + counts + '\n:::',
        '전체 ' + rollup.task_count + '개 과제 중 ' + counts + '입니다. 총예산은 '
          + rollup.budget_total + '백만 원, 집행액은 ' + rollup.spent_total + '백만 원입니다.',
        '### 대표가 이번 주에 볼 것',
        decisions.map(item => '- ' + md(item.id) + ' · ' + md(item.recommendation)
          + ' · 결정 기한 ' + md(item.deadline)).join('\n') || '기록된 결정 요청이 없습니다.',
        '### 사업부별 현황',
        '금액 단위는 백만 원입니다. 미기록은 해당 사업부 산출물이 없는 항목입니다.',
        table(['사업부', '과제', '지연', '주의', '예산'], [
          ...koLabels.map(([key, label]) => divisionRow(label, parts.find(item => item.id === 'rnd.division.' + key)?.facts)),
          divisionRow('합계', rollup),
        ]),
        '### 다음 주에 확인할 것',
        '결정 기한이 지난 항목의 승인 여부와 지연·주의 과제의 예상 종료일 변동을 확인합니다. '
          + '연계 마일스톤의 기한에 영향이 있는 경우 해당 과제와 함께 확인합니다.',
      ],
    },
    {
      title: '지연·주의 과제', summary: '원인과 일정 이탈, 하류 영향 및 마일스톤',
      body: [
        '계획 종료일과 예상 종료일은 원천 자료의 일정입니다. 기준일과 일정 이탈은 지연 판정 산출물에서 가져왔습니다.',
        ...delays.flatMap(task => [
          '### ' + md(task.id) + ' · ' + (task.atRisk ? '주의' : '지연'),
          '원인: ' + md(task.cause || undefined) + ' · 출처: ' + md(task.source),
          '계획 종료 ' + md(task.plannedEnd) + ' · 예상 종료 ' + md(task.expectedEnd)
            + ' · 기준일 ' + md(task.asOf) + ' · 일정 이탈 ' + md(task.slipDays) + '일',
        ]),
        ...(delays.length ? [] : ['기록된 지연·주의 과제가 없습니다.']),
        '### 하류 영향과 마일스톤',
        delays.length ? table(['과제', '직접 연계 과제'], delays.map(task => [
          task.id, task.downstream.join(', ') || '미기록',
        ])) : '기록된 하류 영향이 없습니다.',
        milestones.length ? table(['과제', '마일스톤', '기한', '출처'], milestones) : '기록된 연계 마일스톤이 없습니다.',
      ],
    },
    {
      title: '대표 결정', summary: '결정 기한, 추천안과 선택지 비교',
      body: [
        '결정 요청별 추천안과 기한을 아래에 정리했습니다.',
        decisions.length ? table(['과제', '추천안', '결정 기한'], decisions.map(item => [
          item.id, item.recommendation, item.deadline,
        ])) : '기록된 결정 요청이 없습니다.',
        ...decisions.flatMap(item => [
          '### ' + md(item.id) + ' 선택지 비교',
          '배경: ' + md(item.background || undefined) + ' · 출처: ' + md(item.source),
          table(['선택지', '추천 여부'], item.options.map(option => [
            option, option === item.recommendation ? '추천' : '—',
          ])),
        ]),
        '### 결정 뒤',
        '선택한 안과 결정 시점을 기록하고, 바뀐 일정이나 예산을 다음 취합에서 확인합니다.',
      ],
    },
    {
      title: '데이터와 방법', summary: '데이터 출처와 집계 기준',
      body: [
        '사업부별 현황은 사업부 산출물, 전체 수치와 금액은 취합 산출물에서 가져왔습니다. '
          + '결정 건수는 결정 산출물에 기록된 요청 수입니다.',
        '지연·주의 구분, 일정 이탈, 하류 영향 및 국가과제 마일스톤은 지연 판정 산출물의 기록을 사용했습니다. '
          + '기준일과 출처는 과제별 항목에 표시했습니다.',
        '### 집계 기준',
        '과제 수는 취합 표에 포함된 과제 행의 수입니다. 지연과 주의는 원천 과제 표에 기록된 상태이며, '
          + '두 상태는 각각 별도로 집계합니다. 예산과 집행액은 과제 행의 금액을 합산했습니다.',
        '일정 이탈은 예상 종료일에서 계획 종료일을 뺀 일수입니다. 지연 과제의 기준일이 예상 종료일을 '
          + '지났다면 이미 경과한 일수를 반영하기 위해 기준일을 사용합니다.',
        '하류 영향 표는 직접 연계된 과제를 보여 줍니다. 국가과제 마일스톤에는 직접 연계뿐 아니라 '
          + '후속 과제로 이어지는 관계도 반영합니다. 결정 표의 추천안은 결정 요청에 달린 제안입니다.',
      ],
    },
  ];
}

export type RenderBookforge = (book: string) => Promise<{
  ok: boolean; pdf: string | null; pages: number; qc_pass: boolean; gate_report: string | null; why?: string;
}>;

export async function renderKoBook(parts: Part[], dir: string, render: RenderBookforge) {
  const sections = chapters(parts);
  const project = join(dir, 'ko-book');
  function writeProject(merge: boolean) {
    const book = merge ? join(dir, 'ko-book-merged') : project;
    mkdirSync(join(book, 'chapters'), { recursive: true });
    const entries = merge ? [{
      title: '주간 R&D 취합', summary: '현황, 일정 이탈, 대표 결정 및 집계 기준',
      body: sections.flatMap(section => ['### ' + section.title, ...section.body]),
    }] : sections;
    const outline = entries.map(({ title, summary, body }, index) => {
      const file = 'ch-' + String(index + 1).padStart(2, '0') + '.md';
      writeFileSync(join(book, 'chapters', file), ['# ' + title, ...body].filter(Boolean).join('\n\n') + '\n');
      return { file, title, summary, toc_line: summary };
    });
    writeFileSync(join(book, 'book.json'), JSON.stringify({
      title: '주간 R&D 취합 보고', author: '엘라누스 주간 R&D 취합 기관',
      // CUSTOMER-A 예행 3 D12 — the business cover prints «author · date · series»; without a date it read «기관 · · REPORT 01».
      date: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()),
      style: 'business', length: 'short', images: 'none',
    }));
    writeFileSync(join(book, 'outline.json'), JSON.stringify({ chapters: outline }));
    return book;
  }

  writeProject(false);
  let result = await render(project);
  if (!result.ok && result.gate_report) {
    const report = JSON.parse(readFileSync(result.gate_report, 'utf8')) as {
      fails?: string[];
      gates?: Record<string, { ok: boolean }>;
    };
    const densityFailure = Object.entries(report.gates ?? {}).some(([gate, status]) =>
      /^G0?7(?:-|$)/u.test(gate) && !status.ok)
      || report.fails?.some(failure => /^G0?7(?:[-:]|\b)/u.test(failure));
    if (densityFailure) result = await render(writeProject(true));
  }
  return result;
}
