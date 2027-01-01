import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POWERPOINT-FILL-A-TEMPLATE', title: 'Fill PowerPoint slide text without Office',
  async run(ctx) {
    const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
    const out: string[] = [];
    try {
      const template = join(ctx.universeRoot, 'template.pptx'), file = join(ctx.universeRoot, 'filled.pptx'), event = join(ctx.universeRoot, 'event.json');
      const zip = XLSX.CFB.utils.cfb_new();
      XLSX.CFB.utils.cfb_add(zip, 'ppt/presentation.xml', Buffer.from('<p:presentation><p:sldSz cx="1000" cy="1000"/></p:presentation>'));
      XLSX.CFB.utils.cfb_add(zip, 'ppt/slides/slide1.xml', Buffer.from('<p:sld><a:p><a:r><a:rPr b="1"/><a:t>{{na</a:t></a:r><a:r><a:t>m</a:t></a:r><a:r><a:t>e}} {{missing}}</a:t></a:r></a:p></p:sld>'));
      XLSX.CFB.utils.cfb_add(zip, 'ppt/slides/slide2.xml', Buffer.from('<p:sld/>'));
      XLSX.CFB.utils.cfb_add(zip, 'ppt/slides/slide3.xml', Buffer.from('<p:sld><p:graphicFrame><p:xfrm><a:off x="0" y="700"/><a:ext cx="100" cy="200"/></p:xfrm><a:tbl><a:tr h="200"><a:tc><a:p><a:r><a:t>{{#ro</a:t></a:r><a:r><a:t>ws}}{{item}}</a:t></a:r></a:p></a:tc></a:tr></a:tbl></p:graphicFrame></p:sld>'));
      XLSX.CFB.utils.cfb_add(zip, 'ppt/slides/_rels/slide2.xml.rels', Buffer.from('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide9.xml"/></Relationships>'));
      XLSX.CFB.utils.cfb_add(zip, 'ppt/notesSlides/notesSlide9.xml', Buffer.from('<p:notes><a:p><a:r><a:t>{{note}} {{absent}}</a:t></a:r></a:p></p:notes>'));
      XLSX.CFB.utils.cfb_add(zip, 'ppt/slides/slide4.xml', Buffer.from('<p:sld><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Sales chart"/></p:nvGraphicFramePr><c:chart r:id="rId1"/></p:graphicFrame><p:pic><p:nvPicPr><p:cNvPr id="6" name="Logo" descr="{{logo}}"/></p:nvPicPr></p:pic></p:sld>'));
      XLSX.CFB.utils.cfb_add(zip, 'ppt/charts/chart1.xml', Buffer.from('<c:chartSpace>old data</c:chartSpace>'));
      const source = XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip' }) as Buffer;
      writeFileSync(template, source); writeFileSync(event, JSON.stringify({ template, file, values: { name: 'A & B', note: 'memo' }, rows: [{ item: 'One' }, { item: 'Two' }] }));
      console.log = (...v) => out.push(v.join(' ')); console.error = () => {};
      setShellApprover(async () => 'allow-once');
      const program = new Command(); registerWinDoCommands(program);
      await program.parseAsync(['node', 'eln', 'win', 'do', 'powerpoint.fill', '--input', event]);
      const response = JSON.parse(out[0] ?? '{}');
      if (!response.result?.ok) throw Error(`expected successful fill; observed ${JSON.stringify(response)}`);
      const result = response.result.result;
      if (JSON.stringify(result.missing) !== '[{"slide":1,"name":"missing"},{"slide":2,"name":"absent"},{"slide":4,"name":"logo"}]' || JSON.stringify(result.unchanged) !== '[4]' || JSON.stringify(result.overflow) !== '[3]' || JSON.stringify(result.charts) !== '[{"slide":4,"name":"Sales chart"}]') throw Error(`expected missing on slides 1, 2 and 4, unchanged slide 4, overflow on slide 3 and Sales chart on slide 4; observed ${JSON.stringify(result)}`);
      const bytes = readFileSync(file), filled = XLSX.CFB.read(bytes, { type: 'buffer' });
      const text = (path: string) => Buffer.from(filled.FileIndex[filled.FullPaths.indexOf('Root Entry/' + path)]?.content ?? []).toString();
      const expected = '<p:sld><a:p><a:r><a:rPr b="1"/><a:t>A &amp; B</a:t></a:r><a:r><a:t></a:t></a:r><a:r><a:t> {{missing}}</a:t></a:r></a:p></p:sld>';
      if (text('ppt/slides/slide1.xml') !== expected) throw Error(`expected ${expected}; observed ${text('ppt/slides/slide1.xml')}`);
      if (text('ppt/slides/slide2.xml') !== '<p:sld/>' || !bytes.subarray(0, source.length).equals(source)) throw Error('expected unchanged slide and original ZIP prefix; observed modified bytes');
      const expectedTable = '<p:sld><p:graphicFrame><p:xfrm><a:off x="0" y="700"/><a:ext cx="100" cy="400"/></p:xfrm><a:tbl><a:tr h="200"><a:tc><a:p><a:r><a:t></a:t></a:r><a:r><a:t>One</a:t></a:r></a:p></a:tc></a:tr><a:tr h="200"><a:tc><a:p><a:r><a:t></a:t></a:r><a:r><a:t>Two</a:t></a:r></a:p></a:tc></a:tr></a:tbl></p:graphicFrame></p:sld>';
      if (text('ppt/slides/slide3.xml') !== expectedTable) throw Error(`expected ${expectedTable}; observed ${text('ppt/slides/slide3.xml')}`);
      if (text('ppt/charts/chart1.xml') !== '<c:chartSpace>old data</c:chartSpace>') throw Error(`expected old chart data; observed ${text('ppt/charts/chart1.xml')}`);
      const expectedNote = '<p:notes><a:p><a:r><a:t>memo {{absent}}</a:t></a:r></a:p></p:notes>';
      if (text('ppt/notesSlides/notesSlide9.xml') !== expectedNote) throw Error(`expected ${expectedNote}; observed ${text('ppt/notesSlides/notesSlide9.xml')}`);
      ctx.recorder.event('powerpoint.fill.partial', { ok: true });
      return { ok: true, summary: 'Slide text, table rows and notes filled; old charts reported', observations: [] };
    } finally { console.log = oldLog; console.error = oldError; process.exitCode = oldExit; setShellApprover(null); }
  },
}];
