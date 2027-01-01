// WORD-CHANGES-AND-COMMENTS-READ — real attachment extraction through extractDocx, with a synthetic .docx outside.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import { extractDocx } from '../../../extractors.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr/><w:commentRangeStart w:id="0"/><w:r><w:t>Payment</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>
<w:del w:id="1" w:author="Alex" w:date="2026-01-02T10:00:00Z"><w:r><w:delText>thirty</w:delText></w:r></w:del><w:ins w:id="2" w:author="Alex" w:date="2026-01-02T10:01:00Z"><w:r><w:t>forty</w:t></w:r></w:ins> days.</w:p>
<w:p><w:moveFrom w:id="3" w:author="Bailey" w:date="2026-01-03T11:00:00Z"><w:r><w:delText>before</w:delText></w:r></w:moveFrom><w:moveTo w:id="3" w:author="Bailey" w:date="2026-01-03T11:00:00Z"><w:r><w:t>after</w:t></w:r></w:moveTo><w:commentRangeStart w:id="1"/><w:r><w:t>delivery</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Table row </w:t></w:r><w:del w:id="4" w:author="Casey" w:date="2026-01-04T12:00:00Z"><w:r><w:delText>old</w:delText></w:r></w:del><w:ins w:id="5" w:author="Casey" w:date="2026-01-04T12:00:00Z"><w:r><w:t>new</w:t></w:r></w:ins></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`;
const commentsXml = `<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="Dana" w:date="2026-01-05T09:00:00Z"><w:p><w:r><w:t>Confirm the amount.</w:t></w:r></w:p></w:comment><w:comment w:id="1" w:author="Eli" w:date="2026-01-06T09:00:00Z"><w:p><w:r><w:t>Move this clause.</w:t></w:r></w:p></w:comment></w:comments>`;

async function makeDocx(path: string, changed: boolean): Promise<void> {
  const zip = new JSZip();
  zip.file('word/document.xml', changed ? documentXml : `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Plain contract text.</w:t></w:r></w:p></w:body></w:document>`);
  if (changed) zip.file('word/comments.xml', commentsXml);
  await writeFile(path, await zip.generateAsync({ type: 'nodebuffer' }));
}
function missing(text: string, needle: string): string | undefined { return text.includes(needle) ? undefined : `expected ${JSON.stringify(needle)} in observed ${JSON.stringify(text)}`; }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORD-CHANGES-AND-COMMENTS-READ',
  title: 'Chat reads tracked Word changes and anchored comments',
  async run(ctx) {
    const changedPath = join(ctx.universeRoot, 'contract.docx');
    const plainPath = join(ctx.universeRoot, 'plain.docx');
    await makeDocx(changedPath, true);
    await makeDocx(plainPath, false);
    const before = await readFile(changedPath);
    const changed = await extractDocx(changedPath);
    const after = await readFile(changedPath);
    const plain = await extractDocx(plainPath);
    const checks = [
      missing(changed.text, 'Paymentforty'),
      missing(changed.text, 'delivery'),
      missing(changed.text, 'old "thirty"; new "forty"'),
      missing(changed.text, 'Changed by Alex'),
      missing(changed.text, 'old "before"; new "after"'),
      missing(changed.text, 'Changed by Bailey'),
      missing(changed.text, 'old "old"; new "new"'),
      missing(changed.text, 'paragraph 3'),
      missing(changed.text, 'anchored text "Payment"'),
      missing(changed.text, 'anchored text "delivery"'),
      missing(changed.text, 'Comment by Dana'),
      missing(changed.text, 'Comment by Eli'),
      missing(changed.text, 'Table row new'),
    ].filter((item): item is string => Boolean(item));
    if (before.compare(after) !== 0) return simWorldFailure('expected source docx unchanged; observed bytes changed', 'source docx was modified');
    if (plain.text !== 'Plain contract text.\n\n') return simWorldFailure(`expected plain text unchanged; observed ${JSON.stringify(plain.text)}`, 'plain documents remain unchanged');
    if (checks.length) return simWorldFailure(checks.join('\n'), checks[0]);
    ctx.recorder.event('word.review.read', { changes: 3, comments: 2, tableChange: true, plainUnchanged: true });
    return { ok: true };
  },
}];
