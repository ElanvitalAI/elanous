import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createAppAuth } from './app-auth.js';

test('named invitations are claimed once across processes and removal survives restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-people-'));
  const key = randomBytes(32).toString('hex');
  const now = Date.UTC(2026, 0, 1);
  try {
    const auth = createAppAuth({ dir, key, now: () => now });
    const a = auth.createPerson({ appSlug: 'notes', invitedBy: 'owner', name: 'One', ttlMs: 86400000 });
    const b = auth.createPerson({ appSlug: 'notes', invitedBy: 'owner', name: 'Two', ttlMs: 86400000 });
    expect(auth.listPeople('notes').map(p => p.status)).toEqual(['invited', 'invited']);
    const runner = join(dir, 'worker.ts');
    writeFileSync(runner, `import { createAppAuth } from ${JSON.stringify(import.meta.resolve('./app-auth.js'))};\nconst a = createAppAuth({dir: process.env.DIR!, key: process.env.KEY!, now: () => ${now}});\nconsole.log(JSON.stringify(a.acceptInvitation({appSlug:'notes',token:process.env.INVITE!})));`);
    const start = () => Bun.spawn(['bun', runner], { env: { ...process.env, DIR: dir, KEY: key, INVITE: a.token }, stdout: 'pipe', stderr: 'pipe' });
    const one = start(), two = start();
    const results = await Promise.all([one, two].map(async p => ({ code: await p.exited, text: await new Response(p.stdout).text() })));
    expect(results.map(r => r.code)).toEqual([0, 0]);
    const answers = results.map(r => JSON.parse(r.text) as { status: number; cookie?: string });
    expect(answers.map(r => r.status).sort()).toEqual([200, 401]);
    const cookie = answers.find(r => r.status === 200)!.cookie!;
    expect(auth.listPeople('notes').map(p => p.status)).toEqual(['joined', 'invited']);
    expect(auth.removePerson('other', a.id)).toBe(false);
    expect(auth.removePerson('notes', a.id)).toBe(true);
    expect(auth.removePerson('notes', a.id)).toBe(false);
    const restarted = createAppAuth({ dir, key, now: () => now });
    expect(restarted.verifySession({ appSlug: 'notes', token: cookie }).status).toBe(401);
    expect(restarted.listPeople('notes').map(p => p.id)).toEqual([b.id]);
    expect(restarted.acceptInvitation({ appSlug: 'notes', token: a.token }).status).toBe(401);
    const expired = createAppAuth({ dir, key, now: () => now + 86400000 });
    expect(expired.acceptInvitation({ appSlug: 'notes', token: b.token }).status).toBe(401);
    expect(() => auth.createPerson({ appSlug: 'notes', invitedBy: 'owner', name: '', ttlMs: 1 })).toThrow();
    expect(() => auth.createPerson({ appSlug: 'notes', invitedBy: 'owner', name: 'x', ttlMs: 0 })).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
