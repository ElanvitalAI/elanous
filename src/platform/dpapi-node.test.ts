import { expect, test } from 'bun:test';
import { Writable } from 'node:stream';
import pack from '../../graphs/policies/booth-studio-gen3d.yaml';
import { createNodeDpapi } from './dpapi-node.js';

test('Windows DPAPI pipes bytes through the absolute PowerShell executable', async () => {
  const cipher = Buffer.from('synthetic-cipher');
  const clear = Buffer.from('synthetic-clear');
  const timeout = pack.gen3d.dpapi_timeout_ms;
  const root = 'C:\\Windows';
  const dpapi = createNodeDpapi(timeout, 'win32', root, (file, args, options, callback) => {
    expect(file).toBe(root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(args.slice(0, -1)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
    expect(args.join(' ').includes(cipher.toString('base64'))).toBe(false);
    expect(args.join(' ').includes(clear.toString('base64'))).toBe(false);
    expect(options).toMatchObject({ timeout, windowsHide: true });
    const stdin = new Writable({
      write(chunk, _encoding, done) {
        expect(chunk.toString() === cipher.toString('base64')).toBe(true);
        done();
      },
      final(done) {
        callback(null, clear.toString('base64'));
        done();
      },
    });
    return { stdin };
  });
  expect(dpapi.available()).toBe(true);
  expect(Buffer.from(await dpapi.unprotect(cipher)).equals(clear)).toBe(true);
  expect(createNodeDpapi(timeout, 'darwin').available()).toBe(false);
});

test('PowerShell errors redact captured stdout and diagnostic text', async () => {
  const dpapi = createNodeDpapi(pack.gen3d.dpapi_timeout_ms, 'win32', 'C:\\Windows', (_file, _args, _options, callback) => ({
    stdin: new Writable({
      write(_chunk, _encoding, done) {
        callback(new Error('synthetic diagnostic'), 'synthetic output');
        done();
      },
    }),
  }));
  await expect(dpapi.unprotect(Buffer.from('fixture'))).rejects.toThrow(/^Windows DPAPI process failed$/);
});

test('protect uses CurrentUser and keeps the clear value off the command line', async () => {
  const clear = Buffer.from('synthetic input');
  const cipher = Buffer.from('synthetic envelope');
  const adapter = createNodeDpapi(pack.gen3d.dpapi_timeout_ms, 'win32', 'C:\\Windows', (_file, args, _options, callback) => {
    expect(args.at(-1)).toContain("::Protect($inputBytes, $null, 'CurrentUser')");
    expect(args.join(' ')).not.toContain(clear.toString('base64'));
    expect(args.join(' ')).not.toContain(clear.toString());
    return { stdin: new Writable({
      write(chunk, _encoding, done) {
        expect(chunk.toString()).toBe(clear.toString('base64'));
        callback(null, cipher.toString('base64'));
        done();
      },
    }) };
  });
  expect(Buffer.from(await adapter.protect(clear)).equals(cipher)).toBe(true);
});
