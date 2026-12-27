import { expect, test } from 'bun:test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

test('two readers survive an interrupted partial record without losing or duplicating rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incremental-tail-processes-'));
  const file = join(root, 'events.jsonl');
  const script = join(root, 'reader.ts');
  const children: ChildProcessWithoutNullStreams[] = [];
  try {
    writeFileSync(file, '{"id":"a"}\n');
    writeFileSync(script, `
import { createInterface } from 'node:readline';
import { readJsonlTail } from ${JSON.stringify(join(import.meta.dir, 'index.ts'))};
const policy = { decode: (line) => JSON.parse(line).id };
let result = readJsonlTail(process.env.TEST_LEDGER, null, policy);
const say = () => console.log(JSON.stringify({ kind: result.kind, rows: result.rows, bytes: result.bytesRead }));
say();
for await (const line of createInterface({ input: process.stdin })) {
  if (line !== 'read') process.exit(2);
  result = readJsonlTail(process.env.TEST_LEDGER, result.state, policy);
  say();
}
`);
    const start = () => {
      const child = spawn(process.execPath, [script], {
        env: { ...process.env, TEST_LEDGER: file },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      children.push(child);
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const next = async () => {
        const result = await lines.next();
        if (result.done) throw new Error('reader exited before returning a result');
        return JSON.parse(result.value) as { kind: string; rows: string[]; bytes: number };
      };
      return { child, next, read: () => { child.stdin.write('read\n'); return next(); } };
    };
    const a = start(), b = start();
    const initial = await Promise.all([a.next(), b.next()]);
    expect(initial.map(r => r.rows)).toEqual([['a'], ['a']]);
    expect(initial.map(r => r.kind)).toEqual(['full', 'full']);

    appendFileSync(file, '{"id":"b"');
    const partial = await Promise.all([a.read(), b.read()]);
    expect(partial.map(r => r.rows)).toEqual([['a'], ['a']]);
    const exited = new Promise<number | null>(resolve => b.child.once('exit', resolve));
    expect(b.child.kill('SIGTERM')).toBe(true);
    await exited;
    expect(b.child.signalCode).toBe('SIGTERM');

    const restarted = start();
    expect((await restarted.next()).rows).toEqual(['a']);
    appendFileSync(file, '}\n');
    const completed = await Promise.all([a.read(), restarted.read()]);
    expect(completed.map(r => r.kind)).toEqual(['append', 'append']);
    expect(completed.map(r => r.rows)).toEqual([['a', 'b'], ['a', 'b']]);
    const repeated = await Promise.all([a.read(), restarted.read()]);
    expect(repeated.map(r => r.kind)).toEqual(['same', 'same']);
    expect(repeated.map(r => r.rows)).toEqual([['a', 'b'], ['a', 'b']]);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
