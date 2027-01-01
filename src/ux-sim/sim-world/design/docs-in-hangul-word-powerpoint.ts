// A made-up project opened through the real document tab and route.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

const cell = (row: number, col: number, text: string) => `<hp:tc><hp:cellAddr rowAddr="${row}" colAddr="${col}"/><hp:subList><hp:p><hp:run><hp:t>${text}</hp:t></hp:run></hp:p></hp:subList></hp:tc>`;
const table = (a: string, b: string, c: string, d: string) => `<hp:tbl><hp:tr>${cell(0, 0, a)}${cell(0, 1, b)}</hp:tr><hp:tr>${cell(1, 0, c)}${cell(1, 1, d)}</hp:tr></hp:tbl>`;
function documentBytes(): Buffer {
  const zip = XLSX.CFB.utils.cfb_new();
  const files = {
    mimetype: 'application/hwp+zip',
    'Contents/content.hpf': '<opf:package xmlns:opf="x"><opf:manifest><opf:item id="s" href="section0.xml"/></opf:manifest><opf:spine><opf:itemref idref="s"/></opf:spine></opf:package>',
    'Contents/section0.xml': `<hs:sec xmlns:hs="x" xmlns:hp="y"><hp:p><hp:run>${table('Apple', 'Pear', 'One', 'Two')}${table('Red', 'Blue', 'Three', 'Four')}</hp:run></hp:p></hs:sec>`,
  };
  for (const [name, value] of Object.entries(files)) XLSX.CFB.utils.cfb_add(zip, name, Buffer.from(value));
  return XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip', compression: true }) as Buffer;
}
function zipOf(files: Record<string, string>): Buffer {
  const zip = XLSX.CFB.utils.cfb_new();
  for (const [name, value] of Object.entries(files)) XLSX.CFB.utils.cfb_add(zip, name, Buffer.from(value));
  return XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip', compression: true }) as Buffer;
}
function wordBytes(): Buffer {
  return zipOf({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word project plan</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Count</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Widget</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Seven</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  });
}
function slidesBytes(): Buffer {
  return zipOf({
    'ppt/presentation.xml': '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId r:id="rId1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId1" Type="urn:office/slide" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml': '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Project slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
    'ppt/slides/_rels/slide1.xml.rels': '<Relationships><Relationship Id="notes" Type="urn:office/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
    'ppt/notesSlides/notesSlide1.xml': '<p:notes xmlns:p="p" xmlns:a="a"><p:sp><p:txBody><a:p><a:r><a:t>Remember the deadline</a:t></a:r></a:p></p:txBody></p:sp></p:notes>',
  });
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-IN-HANGUL-WORD-POWERPOINT',
  title: 'A Hangul document opens and becomes a Markdown copy',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.office', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    // Each engine and retry needs a fresh project: an earlier Markdown copy must not satisfy this run.
    const folder = mkdtempSync(join(ctx.universeRoot, 'office-project-'));
    const client = madeUp(folder, { 'docs/placeholder.md': '# Placeholder' });
    const original = documentBytes();
    writeFileSync(join(folder, 'docs/plan.hwpx'), original);
    const word = wordBytes(), slides = slidesBytes();
    writeFileSync(join(folder, 'docs/word.docx'), word);
    writeFileSync(join(folder, 'docs/slides.pptx'), slides);
    const { DocTabs } = await pagePart('components/design/docs/DocTabs');
    const page = await screen('http://here.test/app/design/docs/?path=docs%2Fplan.hwpx');
    try {
      await page.show(DocTabs, { client });
      check('two tables appear in the open tab', await page.until(() => page.all('table').length === 2), true);
      check('all displayed cells', page.all('table').map(t => [...t.querySelectorAll('th,td')].map(e => e.textContent)), [['Apple', 'Pear', 'One', 'Two'], ['Red', 'Blue', 'Three', 'Four']]);
      const button = page.all('[role="tabpanel"]:not([hidden]) button').find(b => b.textContent === 'Make a Markdown document');
      check('conversion is offered', Boolean(button), true);
      if (button) await page.press(button);
      const target = join(folder, 'docs/plan.md');
      const created = await page.until(() => { try { readFileSync(target); return true; } catch { return false; } });
      check('markdown is created', created, true);
      if (created) check('each table cell is retained', readFileSync(target, 'utf8'), '\n| Apple | Pear |\n| --- | --- |\n| One | Two |\n\n\n| Red | Blue |\n| --- | --- |\n| Three | Four |\n');
      check('original bytes are unchanged', readFileSync(join(folder, 'docs/plan.hwpx')).equals(original), true);
      check('Markdown copy is active before opening Word', await page.until(() => page.all('[role="tab"][aria-selected="true"]').some(tab => tab.getAttribute('title') === 'docs/plan.md')), true);
      const wordRow = page.all('[data-el="design.docs.file"]').find(el => el.getAttribute('title') === 'docs/word.docx');
      check('Word file is listed', Boolean(wordRow), true);
      if (wordRow) await page.press(wordRow);
      check('Word opens with a table', await page.until(() => page.all('[role="tabpanel"]:not([hidden])').some(p => p.textContent?.includes('Word project plan') === true && p.querySelector('table')?.textContent?.includes('Widget') === true)), true);
      const wordButton = page.all('[role="tabpanel"]:not([hidden]) button').find(b => b.textContent === 'Make a Markdown document');
      if (wordButton) await page.press(wordButton);
      check('Word Markdown keeps cells', await page.until(() => { try { return readFileSync(join(folder, 'docs/word.md'), 'utf8') === 'Word project plan\n\n| Name | Count |\n| --- | --- |\n| Widget | Seven |'; } catch { return false; } }), true);
      check('Word source unchanged', readFileSync(join(folder, 'docs/word.docx')).equals(word), true);
      check('Word Markdown copy is active before opening slides', await page.until(() => page.all('[role="tab"][aria-selected="true"]').some(tab => tab.getAttribute('title') === 'docs/word.md')), true);
      const slidesRow = page.all('[data-el="design.docs.file"]').find(el => el.getAttribute('title') === 'docs/slides.pptx');
      check('PowerPoint file is listed', Boolean(slidesRow), true);
      if (slidesRow) await page.press(slidesRow);
      check('PowerPoint opens with slide and notes', await page.until(() => page.all('[role="tabpanel"]:not([hidden])').some(p => p.textContent?.includes('Project slide') === true && p.textContent?.includes('Remember the deadline') === true)), true);
      const slidesButton = page.all('[role="tabpanel"]:not([hidden]) button').find(b => b.textContent === 'Make a Markdown document');
      if (slidesButton) await page.press(slidesButton);
      check('PowerPoint Markdown keeps notes', await page.until(() => { try { const md = readFileSync(join(folder, 'docs/slides.md'), 'utf8'); return md.includes('Project slide') && md.includes('Speaker notes: Remember the deadline'); } catch { return false; } }), true);
      check('PowerPoint source unchanged', readFileSync(join(folder, 'docs/slides.pptx')).equals(slides), true);
    } finally { await page.close(); rmSync(folder, { recursive: true, force: true }); }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
