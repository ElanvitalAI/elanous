import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchRead } from './read';
import { createContextRegistry, tokenizeInput } from '../../context';
import { loadAttachment } from '../../extractors';

test('legacy Hangul documents receive conversion guidance through both read paths', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hwp-guidance-'));
  try {
    const path = join(dir, 'legacy.hwp');
    writeFileSync(path, Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
    const result = await dispatchRead({ file_path: path }, { cwd: dir, signal: new AbortController().signal });
    expect(result.content).toMatch(/save.*\.hwpx.*Hangul/i);
    const reg = createContextRegistry();
    tokenizeInput(path, reg);
    const attachment = [...reg.attachments.values()][0];
    expect(attachment).toBeDefined();
    await loadAttachment(attachment!);
    expect(attachment!.text).toMatch(/save.*\.hwpx.*Hangul/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
