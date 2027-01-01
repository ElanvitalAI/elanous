import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('updateRoom keeps concurrent writers without losing a turn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'host-room-lock-'));
  try {
    const file = join(root, 'room.json');
    const module = join(import.meta.dir, 'host-room.ts');
    const script = `const { updateRoom } = await import(${JSON.stringify(module)}); for (let i = 0; i < 20; i++) updateRoom(process.argv.at(-2), r => { const next = r ?? { hosts: {}, unmeasured: [] }; next.unmeasured.push(process.argv.at(-1)); return next; });`;
    const run = (who: string) => new Promise<number>((resolve) => {
      const child = spawn(process.execPath, ['-e', script, file, who], { stdio: 'ignore' });
      child.on('close', code => resolve(code ?? -1));
    });
    const codes = await Promise.all([run('list'), run('room')]);
    const turns = (JSON.parse(readFileSync(file, 'utf8')) as { unmeasured: string[] }).unmeasured;
    expect(codes).toEqual([0, 0]);
    expect(turns).toHaveLength(40);
    expect(turns.filter(turn => turn === 'list')).toHaveLength(20);
    expect(turns.filter(turn => turn === 'room')).toHaveLength(20);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
