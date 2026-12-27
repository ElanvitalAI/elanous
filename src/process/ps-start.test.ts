import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

test('only a successful own-process birth is reused; other process observations stay fresh', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ps-birth-'));
  try {
    writeFileSync(join(dir, 'ps'), '#!/bin/sh\nprintf "call\\n" >> "$PS_TEST_LOG"\nprintf "%s\\n" "$PS_TEST_OUTPUT"\nexit "${PS_TEST_STATUS:-0}"\n', { mode: 0o755 });
    const script = join(dir, 'check.ts');
    writeFileSync(script, `import { psProcessStartMs } from ${JSON.stringify(join(import.meta.dir, 'ps-start.ts'))};
const values = [];
process.env.PS_TEST_OUTPUT = ''; process.env.PS_TEST_STATUS = '1'; values.push(psProcessStartMs(process.pid));
process.env.PS_TEST_STATUS = '0'; process.env.PS_TEST_OUTPUT = 'broken line'; values.push(psProcessStartMs(process.pid));
process.env.PS_TEST_OUTPUT = 'Mon Jan  1 00:00:00 2024 S'; values.push(psProcessStartMs(process.pid));
process.env.PS_TEST_OUTPUT = 'Tue Jan  2 00:00:00 2024 S'; values.push(psProcessStartMs(process.pid));
values.push(psProcessStartMs(123456789));
process.env.PS_TEST_OUTPUT = 'Tue Jan  2 00:00:00 2024 Z'; values.push(psProcessStartMs(123456789));
process.env.PS_TEST_STATUS = '1'; values.push(psProcessStartMs(123456789));
console.log(JSON.stringify(values));
`);
    const result = spawnSync(process.execPath, ['run', script], {
      encoding: 'utf8', env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ''}`, PS_TEST_LOG: join(dir, 'calls') },
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([null, null, 1704067200000, 1704067200000, 1704153600000, null, null]);
    expect(readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')).toEqual(['call', 'call', 'call', 'call', 'call', 'call']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
