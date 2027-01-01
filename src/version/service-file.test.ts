import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SERVICE_FILE, SERVICE_READY, SERVICE_TRIES, runServiceFile, serviceFile, serviceRunsAlready } from './service-file';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function pack(body = 'console.log(1)'): { bin: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'service-file-'));
  roots.push(root);
  mkdirSync(join(root, 'service'));
  writeFileSync(join(root, SERVICE_FILE), body);
  writeFileSync(join(root, SERVICE_READY), JSON.stringify({ bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') }));
  return { bin: join(root, 'bin'), root };
}
const argv = (...words: string[]) => ['bun', 'elanous.mjs', ...words];

test('the service, the first setup and the commands of the account screen start in the one file, every other command in the source', () => {
  const { bin, root } = pack();
  for (const words of [['nexus', 'run', '--http-port', '1'], ['onboarding', 'sign-in', '--events'], ['ai', '--json'], ['doctor', '--fix'], ['secret', 'backup', 'session', 'save', '--session-stdin'], ['secret', 'list'], ['member', 'status'], ['--config-dir', 'x', 'nexus', 'run']]) expect(serviceFile(bin, argv(...words), {})).toBe(join(root, SERVICE_FILE));
  for (const words of [['nexus', 'stop'], ['nexus', 'show', '--json'], ['secret', 'site'], ['nexus'], ['chat'], []]) expect(serviceFile(bin, argv(...words), {})).toBeNull();
  expect(serviceFile(bin, argv('nexus', 'run'), { ELANOUS_SERVICE_FILE: '0' })).toBeNull();
});

test('a file that is missing, cut short or changed is not used', () => {
  const { bin, root } = pack();
  writeFileSync(join(root, SERVICE_FILE), 'console.log(2)');
  expect(serviceFile(bin, argv('nexus', 'run'), {})).toBeNull();
  writeFileSync(join(root, SERVICE_FILE), 'console');
  expect(serviceFile(bin, argv('nexus', 'run'), {})).toBeNull();
  rmSync(join(root, SERVICE_FILE));
  expect(serviceFile(bin, argv('nexus', 'run'), {})).toBeNull();
});

test('three starts in a row that did not live send the next one to the source', () => {
  const { bin, root } = pack();
  writeFileSync(join(root, SERVICE_TRIES), '2');
  expect(serviceFile(bin, argv('nexus', 'run'), {})).not.toBeNull();
  writeFileSync(join(root, SERVICE_TRIES), '3');
  expect(serviceFile(bin, argv('nexus', 'run'), {})).toBeNull();
  const yesterday = Date.now() / 1000 - 90_000;
  utimesSync(join(root, SERVICE_TRIES), yesterday, yesterday);
  expect(serviceFile(bin, argv('nexus', 'run'), {})).not.toBeNull();
});

test('each version starts its own file, so a version put back starts the one it came with', () => {
  const old = pack('old'), next = pack('next');
  writeFileSync(join(next.root, SERVICE_TRIES), '3');
  expect(serviceFile(next.bin, argv('nexus', 'run'), {})).toBeNull();
  expect(serviceFile(old.bin, argv('nexus', 'run'), {})).toBe(join(old.root, SERVICE_FILE));
});

test('a start beside a service that runs already does not count against the file', async () => {
  const { bin, root } = pack('export {}'), note = join(root, SERVICE_TRIES), own = globalThis as { __elnService?: string; __elnServiceTry?: () => void };
  try {
    for (const [before, during] of [['', '1'], ['2', '3']] as const) {
      if (before) writeFileSync(note, before);
      await runServiceFile(bin, join(root, SERVICE_FILE), argv('nexus', 'run'));
      expect(readFileSync(note, 'utf8')).toBe(during);
      serviceRunsAlready();
      expect(existsSync(note) ? readFileSync(note, 'utf8') : '').toBe(before);
    }
  } finally { delete own.__elnService; delete own.__elnServiceTry; }
});

test('a command loading failure requests source fallback, but a started command is never retried', async () => {
  const own = globalThis as { __elnService?: string; __elnServiceStarted?: boolean };
  const broken = pack('throw new Error("load failed")');
  const started = pack('globalThis.__elnServiceStarted = true; throw new Error("work failed")');
  try {
    expect(await runServiceFile(broken.bin, join(broken.root, SERVICE_FILE), argv('doctor', '--json'))).toBe(false);
    delete own.__elnService;
    await expect(runServiceFile(started.bin, join(started.root, SERVICE_FILE), argv('doctor', '--json'))).rejects.toThrow('work failed');
  } finally { delete own.__elnService; delete own.__elnServiceStarted; }
});

test('three failed imports fall back once, retaining only a safe error category', async () => {
  const { bin, root } = pack('throw Object.assign(new Error("Alice C:\\\\Users\\\\Alice\\\\secret token=abcdefghijk"), { code: "EACCES" })');
  const own = globalThis as { __elnService?: string; __elnServiceTry?: () => void; __elnServiceFallback?: boolean };
  try {
    for (let i = 0; i < 3; i++) {
      delete own.__elnService;
      const file = serviceFile(bin, argv('nexus', 'run'), {});
      expect(file).not.toBeNull();
      // A distinct URL forces each simulated start to evaluate the module again.
      await expect(runServiceFile(bin, `${file}?start=${i}`, argv('nexus', 'run'))).rejects.toThrow();
    }
    delete own.__elnService;
    expect(serviceFile(bin, argv('nexus', 'run'), {})).toBeNull();
    expect(own.__elnServiceFallback).toBe(true);
    const record = readFileSync(join(root, 'service/failure.json'), 'utf8');
    expect(JSON.parse(record).message).toBe('Service file failed: permission denied.');
    expect(record).not.toContain('Alice');
    expect(record).not.toContain('abcdefghijk');
  } finally { delete own.__elnService; delete own.__elnServiceTry; delete own.__elnServiceFallback; }
});
