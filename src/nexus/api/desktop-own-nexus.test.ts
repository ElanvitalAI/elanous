import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DESKTOP_SECRET_HEADER, issueDesktopSecret, verifyDesktopSecretHeader } from '../../boot/desktop-secret.js';
import { desktopOwnNexusAnswer, handleDesktopOwnNexus } from './desktop-own-nexus.js';

const home = mkdtempSync(join(tmpdir(), 'desktop-own-'));
const secret = issueDesktopSecret(home);
afterAll(() => { secret.remove(); rmSync(home, { recursive: true, force: true }); });
const handle = (req: Request, peer: string | undefined, token: string) => handleDesktopOwnNexus(req, peer, token, 42317, req => verifyDesktopSecretHeader(req, home));
const owner = randomBytes(32).toString('hex');
const q = () => randomBytes(32).toString('hex');
const request = (question: string, headers: Record<string, string> = {}) => new Request(`http://127.0.0.1:42317/v1/desktop/own-nexus?question=${question}`, { headers: { [DESKTOP_SECRET_HEADER]: secret.token, ...headers } });

test('only a local verified desktop receives a once-only host-bound answer', async () => {
  const question = q();
  const response = handle(request(question), '127.0.0.1', owner);
  expect(response.status).toBe(200);
  const body = await response.json() as { answer: string };
  expect(body.answer).toBe(desktopOwnNexusAnswer(owner, '127.0.0.1:42317', question));
  expect(body.answer).not.toBe(desktopOwnNexusAnswer(owner, '127.0.0.1:42318', question));
  expect(handle(request(question), '127.0.0.1', owner).status).toBe(409);
  expect(handle(request('bad'), '127.0.0.1', owner).status).toBe(400);
  expect(handle(request(q(), { 'x-forwarded-for': '192.0.2.1' }), '127.0.0.1', owner).status).toBe(403);
  expect(handle(request(q()), undefined, owner).status).toBe(403);
  // a pretend service on another port passes the question on
  expect(handle(new Request(`http://127.0.0.1:42318/v1/desktop/own-nexus?question=${q()}`, { headers: { [DESKTOP_SECRET_HEADER]: secret.token } }), '127.0.0.1', owner).status).toBe(403);
  expect(handle(new Request(`http://127.0.0.1:42317/v1/desktop/own-nexus?question=${q()}`), '127.0.0.1', owner).status).toBe(403);
});
