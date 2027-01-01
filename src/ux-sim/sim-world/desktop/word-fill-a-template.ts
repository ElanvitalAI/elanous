import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORD-FILL-A-TEMPLATE', title: 'Fill a Word template without Word',
  async run(ctx) {
    const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
    const out: string[] = [];
    try {
      const event = join(ctx.universeRoot, 'event.json');
      const file = join(ctx.universeRoot, 'output.docx');
      console.log = (...v) => out.push(v.join(' ')); console.error = () => {};
      setShellApprover(async () => 'allow-once');
      for (const [template, code, message] of [
        ['old.doc', 'WORD_FILL_FAILED', 'Template must be a .docx file; legacy .doc files are not supported'],
        ['notes.txt', 'WORD_FILL_FAILED', 'Template must be a .docx file; legacy .doc files are not supported'],
      ]) {
        writeFileSync(event, JSON.stringify({ template: join(ctx.universeRoot, template), file, values: {} }));
        out.length = 0; process.exitCode = 0;
        const program = new Command(); registerWinDoCommands(program);
        await program.parseAsync(['node', 'eln', 'win', 'do', 'word.fill', '--input', event]);
        const response = JSON.parse(out[0] ?? '{}');
        if (process.exitCode !== 1 || response.ok !== false || response.result?.error?.code !== code || response.result?.error?.message !== message || existsSync(file)) {
          throw Error(`expected ${template} failure ${code}: ${message} and no output; observed ${JSON.stringify(response)}`);
        }
      }
      const archive = XLSX.CFB.utils.cfb_new();
      XLSX.CFB.utils.cfb_add(archive, 'word/document.xml', Buffer.from('<w:document><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hello {{na</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>me}} {{missing}}</w:t></w:r></w:p></w:document>'));
      XLSX.CFB.utils.cfb_add(archive, 'word/header2.xml', Buffer.from('<w:hdr><w:tbl><w:tr><w:tc><w:p><w:r><w:t>{{#it</w:t></w:r><w:r><w:t>ems}}{{product}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:hdr>'));
      XLSX.CFB.utils.cfb_add(archive, 'word/footer1.xml', Buffer.from('<w:ftr><w:p><w:sdt><w:sdtPr><w:tag w:val="client"/></w:sdtPr><w:sdtContent><w:r><w:rPr><w:b/></w:rPr><w:t>placeholder</w:t></w:r><w:r><w:t>extra</w:t></w:r></w:sdtContent></w:sdt></w:p></w:ftr>'));
      XLSX.CFB.utils.cfb_add(archive, 'word/header1.xml', Buffer.from('<w:hdr><w:p><w:r><w:t>{{name}}</w:t></w:r></w:p></w:hdr>'));
      XLSX.CFB.utils.cfb_add(archive, 'word/media/logo', Buffer.from('logo bytes'));
      const template = join(ctx.universeRoot, 'contract.docx');
      const source = XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip' }) as Buffer;
      writeFileSync(template, source);
      writeFileSync(event, JSON.stringify({ template, file, values: { name: '<&한국', client: 'A & B', extra: 'unused' }, rows: [{ product: 'One' }, { product: '두 & 셋' }, { product: 'Three' }] }));
      out.length = 0; process.exitCode = 0;
      const program = new Command(); registerWinDoCommands(program);
      await program.parseAsync(['node', 'eln', 'win', 'do', 'word.fill', '--input', event]);
      const response = JSON.parse(out[0] ?? '{}');
      if (!response.result?.ok) throw Error(`expected filled document; observed ${JSON.stringify(response)}`);
      const result = response.result.result;
      if (JSON.stringify(result.missing) !== '["missing"]' || JSON.stringify(result.unused) !== '["extra"]') throw Error(`expected missing and unused names; observed ${JSON.stringify(result)}`);
      const outputBytes = readFileSync(file);
      if (!outputBytes.subarray(0, source.length).equals(source)) throw Error('expected original ZIP bytes unchanged as a prefix of output');
      const filled = XLSX.CFB.read(outputBytes, { type: 'buffer' });
      const content = (name: string) => Buffer.from(filled.FileIndex[filled.FullPaths.indexOf('Root Entry/' + name)]?.content ?? []).toString();
      if (content('word/document.xml') !== '<w:document><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hello &lt;&amp;한국</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t> {{missing}}</w:t></w:r></w:p></w:document>' || content('word/header1.xml') !== '<w:hdr><w:p><w:r><w:t>&lt;&amp;한국</w:t></w:r></w:p></w:hdr>' || content('word/media/logo') !== 'logo bytes' || !readFileSync(template).equals(source)) throw Error('expected escaped text, unchanged logo and source');
      if (content('word/footer1.xml') !== '<w:ftr><w:p><w:sdt><w:sdtPr><w:tag w:val="client"/></w:sdtPr><w:sdtContent><w:r><w:rPr><w:b/></w:rPr><w:t>A &amp; B</w:t></w:r><w:r><w:t></w:t></w:r></w:sdtContent></w:sdt></w:p></w:ftr>') throw Error(`expected escaped tagged control with first-run formatting; observed ${content('word/footer1.xml')}`);
      if (content('word/header2.xml') !== '<w:hdr><w:tbl><w:tr><w:tc><w:p><w:r><w:t></w:t></w:r><w:r><w:t>One</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t></w:t></w:r><w:r><w:t>두 &amp; 셋</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t></w:t></w:r><w:r><w:t>Three</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:hdr>') throw Error(`expected three item rows; observed ${content('word/header2.xml')}`);
      ctx.recorder.event('word.fill.partial', { ok: true });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally { setShellApprover(null); console.log = oldLog; console.error = oldError; process.exitCode = oldExit; }
  },
}];
