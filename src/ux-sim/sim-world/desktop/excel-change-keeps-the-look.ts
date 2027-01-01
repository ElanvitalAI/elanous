import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import * as XLSX from 'xlsx';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EXCEL-CHANGE-KEEPS-THE-LOOK', title: 'Change workbook cells without losing their appearance',
  async run(ctx) {
    const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
    const logs: string[] = [];
    const check = (condition: boolean, expected: string, observed: unknown) => { if (!condition) throw Error(`expected ${expected}; observed ${JSON.stringify(observed)}`); };
    try {
      const file = join(ctx.universeRoot, 'form.xlsx'), out = join(ctx.universeRoot, 'result.xlsx'), out2 = join(ctx.universeRoot, 'override.xlsx'), event = join(ctx.universeRoot, 'event.json');
      const book = XLSX.utils.book_new();
      const sheet = XLSX.utils.aoa_to_sheet([[0, 'merged', null, 2], ...Array.from({ length: 11 }, () => [0])]);
      sheet.D1 = { t: 'n', f: 'A1+1', v: 2 };
      sheet.D2 = { t: 'n', v: 2 }; sheet.E2 = { t: 'n', v: 3 };
      sheet.D3 = { t: 'n', v: 4 }; sheet.E3 = { t: 'n', v: 5 };
      sheet.F1 = { t: 'n', v: 3 }; sheet.G1 = { t: 'n', v: 4 };
      sheet['!ref'] = 'A1:G12';
      sheet['!merges'] = [{ s: { r: 0, c: 1 }, e: { r: 0, c: 2 } }];
      XLSX.utils.book_append_sheet(book, sheet, '보고 서');
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['other sheet']]), 'Other');
      const raw = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      const archive = XLSX.CFB.read(raw, { type: 'buffer' });
      const part = (name: string) => archive.FileIndex[archive.FullPaths.indexOf(`Root Entry/${name}`)]!;
      const sheetPart = part('xl/worksheets/sheet1.xml');
      const sheetText = Buffer.from(sheetPart.content!).toString().replace(/<c r="(A(?:[1-9]|1[0-2]))"/g, '<c s="1" r="$1"').replace('<c r="D2"><v>2</v></c>', '<c r="D2"><f t="array" ref="D2:E3">ROW()</f><v>2</v></c>').replace('<c r="F1"><v>3</v></c>', '<c r="F1"><f t="shared" si="0" ref="F1:G1">A1+$B$1</f><v>3</v></c>').replace('<c r="G1"><v>4</v></c>', '<c r="G1"><f t="shared" si="0"/><v>4</v></c>').replace('</worksheet>', '<drawing r:id="rId1"/></worksheet>');
      sheetPart.content = Buffer.from(sheetText); sheetPart.size = sheetPart.content.length;
      const styles = part('xl/styles.xml');
      const styleText = Buffer.from(styles.content!).toString()
        .replace('<fills count="2">', '<fills count="3">').replace('</fills>', '<fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/><bgColor indexed="64"/></patternFill></fill></fills>')
        .replace('<borders count="1">', '<borders count="2">').replace('</borders>', '<border><left style="thin"><color rgb="FF000000"/></left><right/><top/><bottom/><diagonal/></border></borders>')
        .replace('<cellXfs count="1">', '<cellXfs count="2">').replace('</cellXfs>', '<xf numFmtId="0" fontId="0" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1"/></cellXfs>');
      styles.content = Buffer.from(styleText); styles.size = styles.content.length;
      const contentTypes = part('[Content_Types].xml');
      contentTypes.content = Buffer.from(Buffer.from(contentTypes.content!).toString().replace('</Types>', '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/><Override PartName="/xl/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/></Types>'));
      contentTypes.size = contentTypes.content.length;
      const add = (path: string, text: string) => XLSX.CFB.utils.cfb_add(archive, path, Buffer.from(text));
      add('xl/worksheets/_rels/sheet1.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>');
      add('xl/drawings/drawing1.xml', '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>9</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>10</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>');
      add('xl/drawings/_rels/drawing1.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>');
      add('xl/charts/chart1.xml', '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:layout/><c:pieChart><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numRef><c:f>\'보고 서\'!$A$1:$A$12</c:f></c:numRef></c:val></c:ser></c:pieChart></c:plotArea><c:plotVisOnly val="1"/></c:chart></c:chartSpace>');
      writeFileSync(file, XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip' }) as Buffer);
      const source = readFileSync(file);
      const entries = (bytes: Buffer) => {
        const c = XLSX.CFB.read(bytes, { type: 'buffer' });
        return new Map<string, Buffer>(c.FullPaths.map((name: string, i: number) => [name.replace(/^Root Entry\//, ''), Buffer.from(c.FileIndex[i]?.content ?? [])]));
      };
      const rawParts = (bytes: Buffer) => {
        // ZIP central-directory and local-header layout: PKWARE APPNOTE §4.3.7 and §4.3.12.
        const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
        let pos = bytes.readUInt32LE(end + 16); const count = bytes.readUInt16LE(end + 10);
        const result = new Map<string, Buffer>();
        for (let i = 0; i < count; i++) {
          const nameLength = bytes.readUInt16LE(pos + 28), extraLength = bytes.readUInt16LE(pos + 30), commentLength = bytes.readUInt16LE(pos + 32);
          const name = bytes.subarray(pos + 46, pos + 46 + nameLength).toString();
          const local = bytes.readUInt32LE(pos + 42), size = bytes.readUInt32LE(pos + 20);
          const data = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
          result.set(name, bytes.subarray(local, data + size)); pos += 46 + nameLength + extraLength + commentLength;
        }
        return result;
      };
      console.log = (...values) => logs.push(values.join(' ')); console.error = () => {};
      setShellApprover(async () => 'allow-once');
      const invoke = async (input: unknown) => {
        writeFileSync(event, JSON.stringify(input)); logs.length = 0; process.exitCode = 0;
        const program = new Command(); registerWinDoCommands(program);
        await program.parseAsync(['node', 'eln', 'win', 'do', 'excel.change', '--input', event]);
        return JSON.parse(logs[0] ?? '{}');
      };
      const changes = Array.from({ length: 12 }, (_, i) => ({ sheet: '보고 서', cell: `A${i + 1}`, value: i + 1 }));
      const result = await invoke({ file, out, changes: [...changes, { sheet: '보고 서', cell: 'C1', value: 'merged value' }, { sheet: '보고 서', cell: 'D1', value: 99 }, { sheet: '보고 서', cell: 'E3', value: 99 }] });
      check(result.ok === true && result.result?.ok === true, 'successful shipped action', result);
      check(JSON.stringify(result.result.result.skipped) === JSON.stringify([{ sheet: '보고 서', cell: 'D1' }, { sheet: '보고 서', cell: 'E3' }]), 'formula D1 and array cell E3 skipped', result);
      check(readFileSync(file).equals(source), 'source bytes unchanged', 'source modified');
      const output = readFileSync(out), oldParts = entries(source), newParts = entries(output);
      for (const [name, old] of oldParts) if (name !== 'xl/workbook.xml' && name !== 'xl/worksheets/sheet1.xml') check(newParts.get(name)?.equals(old) === true, `${name} unchanged`, name);
      const oldRaw = rawParts(source), newRaw = rawParts(output);
      for (const [name, old] of oldRaw) if (name !== 'xl/workbook.xml' && name !== 'xl/worksheets/sheet1.xml') check(newRaw.get(name)?.equals(old) === true, `${name} compressed bytes and local header unchanged`, name);
      const revised = newParts.get('xl/worksheets/sheet1.xml')!.toString();
      for (let i = 1; i <= 12; i++) check(revised.includes(`<c s="1" r="A${i}"><v>${i}</v></c>`), `A${i} style 1 value ${i}`, revised);
      check(newParts.get('xl/styles.xml')!.toString().includes('rgb="FFFF0000"') && newParts.get('xl/styles.xml')!.toString().includes('<left style="thin">'), 'red fill and thin border retained', newParts.get('xl/styles.xml')?.toString());
      check(revised.includes('merged value') && revised.includes('r="B1"') && !revised.includes('r="C1"'), 'merged value at B1', revised);
      check(revised.includes('<f>A1+1</f>') && !revised.includes('<f>A1+1</f><v>'), 'formula retained and cache removed', revised);
      check(revised.includes('<f t="array" ref="D2:E3">ROW()</f>') && revised.includes('<c r="E3"></c>'), 'array formula retained and dependent cache removed', revised);
      check(newParts.get('xl/workbook.xml')!.toString().includes('fullCalcOnLoad="1"'), 'recalculation on opening', newParts.get('xl/workbook.xml')!.toString());
      check(newParts.get('xl/charts/chart1.xml')!.toString().includes('<c:pieChart>') && revised.includes('<drawing r:id="rId1"/>'), 'linked pie chart preserved', revised);
      const override = await invoke({ file, out: out2, overFormula: true, changes: [{ sheet: '보고 서', cell: 'D1', value: 99 }] });
      check(override.ok === true && XLSX.readFile(out2).Sheets['보고 서']?.D1?.v === 99, 'formula overwritten on request', override);
      const sharedOut = join(ctx.universeRoot, 'shared.xlsx');
      const shared = await invoke({ file, out: sharedOut, overFormula: true, changes: [{ sheet: '보고 서', cell: 'F1', value: 77 }] });
      check(shared.ok === true && shared.result?.ok === true, 'shared formula override succeeds', shared);
      const sharedSheet = entries(readFileSync(sharedOut)).get('xl/worksheets/sheet1.xml')!.toString();
      check(sharedSheet.includes('<c r="F1"><v>77</v></c>') && sharedSheet.includes('<c r="G1"><f>B1+$B$1</f></c>'), 'shared formula sibling retains translated references', sharedSheet);
      const groupOut = join(ctx.universeRoot, 'group.xlsx');
      const group = await invoke({ file, out: groupOut, overFormula: true, changes: [{ sheet: '보고 서', cell: 'E3', value: 99 }] });
      check(group.ok !== true || group.result?.ok !== true, 'individual array edit explicitly refused', group);
      check(!existsSync(groupOut) && readFileSync(file).equals(source), 'refused array edit leaves no output and preserves source', group);
      ctx.recorder.event('excel.change.checked', { ok: true });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally { setShellApprover(null); console.log = oldLog; console.error = oldError; process.exitCode = oldExit; }
  },
}];
