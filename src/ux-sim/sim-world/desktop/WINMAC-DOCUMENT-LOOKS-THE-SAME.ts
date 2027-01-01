import { compareDocumentBoth, type DocumentPdf } from '../../../rtcu/multi-os/document-both.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const macPdf: DocumentPdf = {
  app: 'Mac Writer',
  pages: [
    { number: 1, text: 'Customer agreement\nOverview', lines: ['Customer agreement', 'Overview'], fonts: ['Aptos'] },
    { number: 2, text: 'Customer agreement\nThe table continues', lines: ['Customer agreement', 'The table continues'], fonts: ['Aptos'] },
    { number: 3, text: 'Signature\nAppendix', lines: ['Signature', 'Appendix'], fonts: ['Aptos'] },
  ],
};

const windowsPdf: DocumentPdf = {
  app: 'Windows Writer',
  pages: [
    { number: 1, text: 'Customer agreement\nOverview', lines: ['Customer agreement', 'Overview'], fonts: ['Aptos'] },
    { number: 2, text: 'Customer agreement\nThe table continues\nSignature', lines: ['Customer agreement', 'The table continues', 'Signature'], fonts: ['Arial'] },
    { number: 3, text: 'Appendix', lines: ['Appendix'], fonts: ['Arial'] },
  ],
};

const source = new TextEncoder().encode('customer agreement source; do not modify');
const copy = (bytes: Uint8Array): Uint8Array => new Uint8Array(bytes);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-DOCUMENT-LOOKS-THE-SAME',
  title: 'Compare the pages a Windows recipient will see',
  async run(ctx) {
    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('winmac.document.check', { label, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
      }
    };

    ctx.recorder.event('winmac.document.synthetic-event', { file: 'agreement.docx', source: 'mac', copiedTo: 'windows' });
    const result = await compareDocumentBoth('agreement.docx', {
      readOriginal: async () => copy(source),
      copyToWindows: async (file, bytes) => ({ filename: file, bytes: copy(bytes) }),
      createMacPdf: async () => ({ ok: true, pdf: macPdf }),
      createWindowsPdf: async () => ({ ok: true, pdf: windowsPdf }),
    });
    ctx.recorder.event('winmac.document.observed', {
      sentence: result.sentence,
      pagePairs: result.pagePairs,
      originalUnchanged: result.originalUnchanged,
    });

    check('U1 sentence names the differing pages', result.sentence, 'two pages differ');
    check('U1 only pages 2 and 3 differ', result.differences.map(pair => [pair.macPage, pair.windowsPage]), [[2, 2], [3, 3]]);
    check('U1 page 2 names replacement font and moved line', result.differences[0]?.reasons, [
      'font replaced: Aptos → Arial',
      'line moved from Mac page 3 to Windows page 2',
    ]);
    check('U1 page 3 names replacement font and moved line', result.differences[1]?.reasons, [
      'font replaced: Aptos → Arial',
      'line moved from Mac page 3 to Windows page 2',
    ]);
    check('C1 equal page 1 is excluded', result.differences.some(pair => pair.macPage === 1 || pair.windowsPage === 1), false);
    check('C2 original digest is unchanged', result.originalUnchanged, true);
    check('C2 digest before and after', result.originalSha256Before, result.originalSha256After);
    check('U1 page counts are measured', result.pageCount, { mac: 3, windows: 3 });

    const countMismatch = await compareDocumentBoth('agreement.docx', {
      readOriginal: async () => copy(source),
      copyToWindows: async (file, bytes) => ({ filename: file, bytes: copy(bytes) }),
      createMacPdf: async () => ({ ok: true, pdf: macPdf }),
      createWindowsPdf: async () => ({ ok: true, pdf: { ...windowsPdf, pages: windowsPdf.pages.slice(0, 2) } }),
    });
    check('E1 mismatched page count is reported', [countMismatch.sentence, countMismatch.pageCount, countMismatch.differences.map(pair => [pair.macPage, pair.windowsPage])], [
      'two pages differ', { mac: 3, windows: 2 }, [[2, 2], [3, null]],
    ]);

    const unavailable = await compareDocumentBoth('agreement.docx', {
      readOriginal: async () => copy(source),
      copyToWindows: async (file, bytes) => ({ filename: file, bytes: copy(bytes) }),
      createMacPdf: async () => ({ ok: true, pdf: macPdf }),
      createWindowsPdf: async () => ({ ok: false, reason: 'No installed Windows application can open agreement.docx' }),
    });
    check('E2 Windows open failure is explicit', [unavailable.sentence, unavailable.windowsOpen, unavailable.notObserved], [
      'could not be opened there', false, ['Windows PDF not observed: No installed Windows application can open agreement.docx'],
    ]);

    return failures.length ? simWorldFailure(failures.join('\n'), 'document page comparison scene check failed') : { ok: true };
  },
}];
