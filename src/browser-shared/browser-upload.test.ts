import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { uploadAction, uploadPath } from './browser-upload.js';

describe('browser upload', () => {
  test('resolves roots, rejects escapes, hidden files and directories', () => {
    const dir = mkdtempSync(join(tmpdir(), 'upload-test-'));
    try {
      const root = join(dir, 'root'); mkdirSync(root); writeFileSync(join(root, 'file.txt'), 'hello');
      writeFileSync(join(dir, 'outside'), 'x'); writeFileSync(join(root, '.secret'), 'x'); symlinkSync(join(dir, 'outside'), join(root, 'link'));
      const fs = { realpath: realpathSync, isFile: (p: string) => statSync(p).isFile() };
      expect(uploadPath(join(root, 'file.txt'), [root], fs)).toEqual({ ok: true, path: join(realpathSync(root), 'file.txt') });
      expect(uploadPath('', [root], fs)).toEqual({ ok: false, why: 'File path is empty.' });
      expect(uploadPath(join(root, '.secret'), [root], fs)).toEqual({ ok: false, why: 'Hidden files and folders are not allowed.' });
      expect(uploadPath(join(root, 'link'), [root], fs)).toEqual({ ok: false, why: 'File is outside the allowed folders.' });
      expect(uploadPath(join(root, 'missing'), [root], fs)).toEqual({ ok: false, why: 'File could not be read.' });
      mkdirSync(join(root, 'folder'));
      expect(uploadPath(join(root, 'folder'), [root], fs)).toEqual({ ok: false, why: 'Path is not a file.' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('uploads only to file inputs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'upload-test-'));
    try {
      const path = join(dir, 'file.txt'); writeFileSync(path, 'hello');
      const calls: string[] = [];
      let type = 'file';
      const cdp = async (method: string) => {
        calls.push(method);
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
        if (method === 'Runtime.evaluate') return type.toLowerCase() === 'file' ? { result: { objectId: 'file', subtype: 'node' } } : { result: { value: { error: 'Selector is not a file input.' } } };
        if (method === 'DOM.requestNode') return { nodeId: 2 };
        if (method === 'DOM.describeNode') return { node: { nodeName: 'INPUT', attributes: ['type', type] } };
        return {};
      };
      expect(await uploadAction(cdp, { selector: '#file', path }, [dir], async () => {})).toEqual({ uploaded: realpathSync(path), bytes: 5 });
      expect(calls).toEqual(['DOM.getDocument', 'Runtime.evaluate', 'DOM.describeNode', 'DOM.requestNode', 'Runtime.releaseObject', 'DOM.setFileInputFiles']);
      type = 'FILE';
      expect(await uploadAction(cdp, { selector: '#file', path }, [dir], async () => {})).toEqual({ uploaded: realpathSync(path), bytes: 5 });
      type = 'text';
      await expect(uploadAction(cdp, { selector: '#file', path }, [dir], async () => {})).rejects.toThrow('Selector is not a file input.');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
