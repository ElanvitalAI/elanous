// Demo data generator (fictional · 가상) — writes the three division task workbooks of the rnd-weekly demo project from
// tasks.json. Run from the repo root: bun samples/demo-projects/rnd-weekly/tools/make-xlsx.ts
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as XLSX from 'xlsx';

const here = dirname(new URL(import.meta.url).pathname);
const data = JSON.parse(readFileSync(join(here, 'tasks.json'), 'utf8'));
for (const [key, div] of Object.entries<any>(data.divisions)) {
  const wb = XLSX.utils.book_new();
  const rows = [data.columns, ...div.tasks];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = data.columns.map((c: string) => ({ wch: Math.max(10, c.length * 2) }));
  XLSX.utils.book_append_sheet(wb, ws, '과제');
  const ids = new Set(div.tasks.map((t: any[]) => t[0]));
  const log = [['일자', '과제ID', '내용'], ...data.weekLog.filter((l: string[]) => ids.has(l[1]))];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(log), '주간로그');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['안내'], [data.note], ['기준일', data.asOf]]), '안내');
  const out = join(here, '..', 'context', 'rnd', `${key}-rnd-tasks.xlsx`);
  XLSX.writeFile(wb, out);
  console.log(out, div.tasks.length);
}
