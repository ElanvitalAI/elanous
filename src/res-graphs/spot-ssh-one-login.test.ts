// One login per rented server: the ssh settings the join step writes, read back by ssh itself.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = readFileSync(join(import.meta.dir, '../../scripts/res/spot-actuator.sh'), 'utf8');
const writer = /^ssh_alias\(\) \{\n[\s\S]*?^PYALIAS\n\}/mu.exec(script)![0];

function inConfig(run: (alias: (host: string, ip: string) => void, asked: (host: string) => Map<string, string>, file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'spot-ssh-')), file = join(dir, 'config');
  try {
    writeFileSync(file, 'Host other\n  User somebody\n');
    run((host, ip) => {
      const r = spawnSync('bash', ['-c', `${writer}\nssh_alias "$1"`, 'x', ip], { encoding: 'utf8', env: { ...process.env, SSHCFG: file, host, user: 'worker', KEY: join(dir, 'key') } });
      expect(r.stderr).toBe(''); expect(r.status).toBe(0);
    }, host => {
      const r = spawnSync('ssh', ['-G', '-F', file, host], { encoding: 'utf8' });
      expect(r.status).toBe(0);
      return new Map(r.stdout.split('\n').map(l => [l.split(' ')[0]!, l.slice(l.indexOf(' ') + 1)] as const));
    }, file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('every call to a rented server shares one connection, and a dead one is given up after a minute', () => inConfig((alias, asked) => {
  alias('spot-a', '192.0.2.1');
  const a = asked('spot-a');
  expect([a.get('controlmaster'), a.get('controlpersist')]).toEqual(['auto', '120']);
  expect(Number(a.get('serveraliveinterval')) * Number(a.get('serveralivecountmax'))).toBe(60); // 출처: scripts/res/spot-actuator.sh ssh_alias
  expect(asked('other').get('controlmaster')).toBe('false');
}));

test('two servers, and one server with a new address, never share a connection', () => inConfig((alias, asked, file) => {
  alias('spot-a', '192.0.2.1'); alias('spot-b', '192.0.2.2');
  const first = asked('spot-a').get('controlpath')!;
  expect(first).toMatch(/\/\.ssh\/spot-[0-9a-f]{40}$/u);
  expect(asked('spot-b').get('controlpath')).not.toBe(first);
  alias('spot-a', '192.0.2.3');
  expect(asked('spot-a').get('controlpath')).not.toBe(first);
  alias('spot-a', '');
  expect(readFileSync(file, 'utf8')).not.toContain('spot-a');
  expect(asked('spot-b').get('controlmaster')).toBe('auto');
}));
