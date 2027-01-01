import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORD-LETTERS-FROM-A-LIST', title: 'Letters are reviewed before generation',
  async run(ctx) {
    const log = console.log, error = console.error, exit = process.exitCode;
    const out: string[] = [];
    try {
      const template = join(ctx.universeRoot, 'template.docx');
      const list = join(ctx.universeRoot, 'people.xlsx');
      const event = join(ctx.universeRoot, 'event.json');
      const zip = XLSX.CFB.utils.cfb_new();
      XLSX.CFB.utils.cfb_add(zip, 'word/document.xml', Buffer.from('<w:document><w:p><w:r><w:t>{{이름}} / {{address}} / {{amount}} / {{date}}</w:t></w:r></w:p></w:document>'));
      writeFileSync(template, XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip' }) as Buffer);
      const book = XLSX.utils.book_new();
      const rows: (string | number)[][] = [['이름', 'address', 'amount', 'date']];
      // source: user contract WORD-LETTERS-FROM-A-LIST, a list of one hundred people.
      for (let i = 1; i <= 100; i++) rows.push([`Person${i}`, i === 3 ? '' : `Place${i}`, i, 45292]);
      const sheet = XLSX.utils.aoa_to_sheet(rows);
      for (let r = 2; r <= 101; r++) { sheet[`C${r}`]!.z = '0.00'; sheet[`D${r}`]!.z = 'yyyy-mm-dd'; }
      XLSX.utils.book_append_sheet(book, sheet, 'People');
      writeFileSync(list, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
      const request = { template, list, sheet: 'People', outputDir: ctx.universeRoot, pattern: '{{이름}}_letter' };
      console.log = (...v) => out.push(v.join(' ')); console.error = () => {};
      let allowed = false;
      setShellApprover(async () => allowed ? 'allow-once' : 'deny-once');
      const invoke = async (input: unknown) => {
        writeFileSync(event, JSON.stringify(input)); out.length = 0; process.exitCode = 0;
        const program = new Command(); registerWinDoCommands(program);
        await program.parseAsync(['node', 'eln', 'win', 'do', 'word.fill-many', '--input', event]);
        return JSON.parse(out[0] ?? '{}');
      };
      const plan = await invoke(request);
      if (!plan.result?.ok || plan.result.result.count !== 100 || JSON.stringify(plan.result.result.emptyRows) !== '[4]' || JSON.stringify(plan.result.result.duplicates) !== '[]' || JSON.stringify(plan.result.result.examples) !== JSON.stringify([{ row: 2, text: 'Person1 / Place1 / 1.00 / 2024-01-01' }, { row: 101, text: 'Person100 / Place100 / 100.00 / 2024-01-01' }, { row: 4, text: 'Person3 /  / 3.00 / 2024-01-01' }])) throw Error(`expected 100, first/longest/gap examples, one empty row and no duplicates; observed ${JSON.stringify(plan)}`);
      if (readdirSync(ctx.universeRoot).some(x => x.endsWith('_letter.docx'))) throw Error('expected no letters before approval; observed a letter');
      const denied = await invoke({ ...request, approvedHash: plan.result.result.listHash });
      if (denied.approvalRequired !== true || existsSync(join(ctx.universeRoot, 'Person1_letter.docx'))) throw Error(`expected approval refusal and no letter; observed ${JSON.stringify(denied)}`);
      allowed = true;
      writeFileSync(join(ctx.universeRoot, 'Person50_letter.docx'), 'occupied');
      const interrupted = await invoke({ ...request, approvedHash: plan.result.result.listHash });
      if (interrupted.result?.ok !== false || interrupted.result.result.completed !== 49 || existsSync(join(ctx.universeRoot, 'Person51_letter.docx'))) throw Error(`expected 49 completed before conflict; observed ${JSON.stringify(interrupted)}`);
      unlinkSync(join(ctx.universeRoot, 'Person50_letter.docx'));
      const done = await invoke({ ...request, approvedHash: plan.result.result.listHash });
      if (!done.result?.ok || done.result.result.completed !== 100) throw Error(`expected 100 completed files; observed ${JSON.stringify(done)}`);
      for (let i = 1; i <= 100; i++) {
        const archive = XLSX.CFB.read(readFileSync(join(ctx.universeRoot, `Person${i}_letter.docx`)), { type: 'buffer' });
        const xml = Buffer.from(archive.FileIndex[archive.FullPaths.indexOf('Root Entry/word/document.xml')]?.content ?? []).toString();
        const expected = `<w:document><w:p><w:r><w:t>Person${i} / ${i === 3 ? '' : `Place${i}`} / ${i}.00 / 2024-01-01</w:t></w:r></w:p></w:document>`;
        if (xml !== expected) throw Error(`expected row ${i}: ${expected}; observed ${xml}`);
      }
      unlinkSync(join(ctx.universeRoot, 'Person50_letter.docx'));
      const again = await invoke({ ...request, approvedHash: plan.result.result.listHash });
      if (!again.result?.ok || again.result.result.completed !== 100) throw Error(`expected resume of 100; observed ${JSON.stringify(again)}`);
      sheet.A3!.v = 'Person1'; writeFileSync(list, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
      const duplicates = await invoke(request);
      if (!duplicates.result?.ok || JSON.stringify(duplicates.result.result.duplicates) !== '["Person1"]' || !duplicates.result.result.filenameError) throw Error(`expected duplicate name and filename warning; observed ${JSON.stringify(duplicates)}`);
      sheet.A2!.v = 'Changed'; writeFileSync(list, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
      const changed = await invoke({ ...request, approvedHash: plan.result.result.listHash });
      if (changed.result?.ok !== false || !changed.result.error.message.includes('changed after approval')) throw Error(`expected changed-list refusal; observed ${JSON.stringify(changed)}`);
      sheet.B1!.v = 'wrong'; writeFileSync(list, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
      const missing = await invoke({ ...request, pattern: '{{이름}}_other' });
      if (missing.result?.ok !== false || !missing.result.error.message.includes('Missing columns: address') || existsSync(join(ctx.universeRoot, 'Person1_other.docx'))) throw Error(`expected missing address before output; observed ${JSON.stringify(missing)}`);
      ctx.recorder.event('word.fill-many.checked', { ok: true });
      return { ok: true };
    } catch (e) { return { ok: false, diff: String(e) }; }
    finally { setShellApprover(null); console.log = log; console.error = error; process.exitCode = exit; }
  },
}];
