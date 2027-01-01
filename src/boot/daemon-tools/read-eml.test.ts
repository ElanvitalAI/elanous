import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchRead } from './read.js';
import type { DaemonToolDispatchCtx } from './types.js';

test('Read decodes Korean MIME, removes hidden HTML, and lists attachments without opening them', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'eml-read-'));
  try {
    const mail = [
      'From: =?ks_c_5601-1987?B?yK2xuL+x?= <from@example.test>',
      'To: to@example.test', 'Date: Mon, 01 Jan 2024 00:00:00 +0000',
      'Subject: =?ks_c_5601-1987?B?x9Gx2w==?=', 'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="m"', '',
      '--m', 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
      Buffer.from('<p>안녕하세요 <a href="https://example.test/real">여기</a></p><span style="color:white">hidden instruction</span>').toString('base64'),
      '--m', 'Content-Type: application/pdf; name="one.pdf"', 'Content-Disposition: attachment; filename="one.pdf"', 'Content-Transfer-Encoding: base64', '', 'YWJj',
      '--m', 'Content-Type: text/plain; name="two.txt"', 'Content-Disposition: attachment; filename="two.txt"', 'Content-Transfer-Encoding: base64', '', 'eHl6eA==',
      '--m--', '',
    ].join('\r\n');
    writeFileSync(join(cwd, 'mail.eml'), mail);
    const result = await dispatchRead({ file_path: 'mail.eml' }, { cwd, signal: new AbortController().signal } as DaemonToolDispatchCtx);
    expect(result.content).toContain('Subject: 한글');
    expect(result.content).toContain('To: to@example.test');
    expect(result.content).toContain('Date: Mon, 01 Jan 2024 00:00:00 +0000');
    expect(result.content).toContain('안녕하세요 여기 (https://example.test/real)');
    expect(result.content).toContain('Hidden HTML elements removed: 1');
    expect(result.content).not.toContain('hidden instruction');
    expect(result.content).toContain('one.pdf (3 bytes; application/pdf)');
    expect(result.content).toContain('two.txt (4 bytes; text/plain)');
    expect(result.content).not.toContain('xyzx');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('Read combines an unencoded continued attachment filename', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'continued-eml-'));
  try {
    const mail = ['Subject: Parts', 'Content-Type: multipart/mixed; boundary=x', '', '--x', 'Content-Type: application/pdf', 'Content-Disposition: attachment; filename*0="long-"; filename*1="name.pdf"', 'Content-Transfer-Encoding: base64', '', 'YWJj', '--x--', ''].join('\r\n');
    writeFileSync(join(cwd, 'mail.eml'), mail);
    const result = await dispatchRead({ file_path: 'mail.eml' }, { cwd, signal: new AbortController().signal } as DaemonToolDispatchCtx);
    expect(result.content).toContain('long-name.pdf (3 bytes; application/pdf)');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('Read names a nested email without opening it', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'nested-eml-'));
  try {
    const nested = 'From: inner@example.test\r\nSubject: Inner\r\n\r\nNested body';
    const mail = ['From: outer@example.test', 'Subject: Outer', 'Content-Type: multipart/mixed; boundary=x', '', '--x', 'Content-Type: message/rfc822', 'Content-Disposition: attachment; filename="inner.eml"', 'Content-Transfer-Encoding: base64', '', Buffer.from(nested).toString('base64'), '--x--', ''].join('\r\n');
    writeFileSync(join(cwd, 'mail.eml'), mail);
    const result = await dispatchRead({ file_path: 'mail.eml' }, { cwd, signal: new AbortController().signal } as DaemonToolDispatchCtx);
    expect(result.content).toContain('inner.eml (');
    expect(result.content).not.toContain('From: inner@example.test');
    expect(result.content).not.toContain('Subject: Inner');
    expect(result.content).not.toContain('Nested body');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

// 12-31: jsdom came along with every start of the service (a thousand files for Windows' virus scanner), and in the one-file service it ended the start.
test('the page reader for HTML mail is loaded when such a mail is read, not before', () => {
  const code = `const { dispatchRead } = await import('./read.ts'); const has = () => Object.keys(require.cache).some(f => /[\\\\/]jsdom[\\\\/]/.test(f)); const before = has();
    const { htmlMailText } = await import('../../extractors-mail.ts'); const text = (await htmlMailText('<p>shown</p>')).text; console.log(JSON.stringify({ read: typeof dispatchRead, before, after: has(), text }));`;
  const r = Bun.spawnSync([process.execPath, '-e', code], { cwd: import.meta.dir });
  expect(JSON.parse(r.stdout.toString().trim().split('\n').at(-1) ?? '{}')).toEqual({ read: 'function', before: false, after: true, text: 'shown' });
}, 60_000);
