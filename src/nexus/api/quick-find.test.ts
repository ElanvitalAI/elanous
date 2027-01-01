import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleQuickFind, handleQuickOpen } from './quick-find.js';
import { isHiddenOrKeyPath, localEntrySource, oneBox } from '../../one-box/index.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'quick-find-'));
  roots.push(root);
  const apps = join(root, 'Applications');
  const docs = join(root, 'Documents');
  const hiddenDir = join(docs, '.ssh');
  const gitDir = join(docs, '.git');
  mkdirSync(apps, { recursive: true });
  mkdirSync(hiddenDir, { recursive: true });
  mkdirSync(gitDir, { recursive: true });

  const notesApp = join(apps, 'Notes.app');
  const reportFile = join(docs, 'QuarterlyReport.pdf');
  const keyFile = join(docs, 'prod-deploy.pem');
  const envFile = join(docs, '.env.production');
  const sshKey = join(hiddenDir, 'id_ed25519');
  const gitConfig = join(gitDir, 'config');
  writeFileSync(notesApp, '');
  writeFileSync(reportFile, 'pdf');
  writeFileSync(keyFile, 'key');
  writeFileSync(envFile, 'SECRET=1');
  writeFileSync(sshKey, 'ssh');
  writeFileSync(gitConfig, 'git');
  return { root, apps, docs, notesApp, reportFile, keyFile, envFile, sshKey, gitConfig };
}

test('finds programs and files by name and never offers hidden folders or key files', async () => {
  const f = makeFixture();
  const find = async (q: string) => {
    const res = await handleQuickFind(new Request(`http://127.0.0.1/v1/quick/find?q=${encodeURIComponent(q)}`), {
      programDirs: [f.apps],
      fileDirs: [f.docs],
      systemSearch: async () => [
        { kind: 'file', name: 'id_ed25519', path: f.sshKey, detail: f.sshKey },
        { kind: 'file', name: 'prod-deploy.pem', path: f.keyFile, detail: f.keyFile },
      ],
    });
    expect(res.status).toBe(200);
    return (await res.json()) as { ok: boolean; items: Array<{ kind: string; name: string; path: string }>; timedOut: boolean };
  };

  expect((await find('Notes')).items.map(i => i.path)).toEqual([f.notesApp]);
  expect((await find('Quarterly')).items.map(i => i.path)).toEqual([f.reportFile]);
  expect((await find('prod-deploy')).items).toEqual([]);
  expect((await find('id_ed25519')).items).toEqual([]);
  expect((await find('config')).items).toEqual([]);
  expect((await find('.env')).items).toEqual([]);
  expect(isHiddenOrKeyPath(f.sshKey, f.root)).toBe(true);
  expect(isHiddenOrKeyPath(f.keyFile, f.root)).toBe(true);
  expect(isHiddenOrKeyPath(f.envFile, f.root)).toBe(true);
  expect(isHiddenOrKeyPath(f.reportFile, f.root)).toBe(false);
});

test('opens locally on the computer, offers on the phone, and refuses hidden/key files', async () => {
  const f = makeFixture();
  const opened: string[] = [];
  const open = async (body: unknown) => {
    const res = await handleQuickOpen(new Request('http://127.0.0.1/v1/quick/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }), { openPath: async (p) => { opened.push(p); } });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  const localRes = await open({ path: f.notesApp, kind: 'program' });
  expect(localRes.status).toBe(200);
  expect(localRes.json.opened).toBe(true);
  expect(localRes.json.where).toBe('local');
  expect(opened).toEqual([f.notesApp]);

  const phoneOffer = await open({ path: f.reportFile, kind: 'file', on: 'phone' });
  expect(phoneOffer.status).toBe(200);
  expect(phoneOffer.json.offered).toBe(true);
  expect(phoneOffer.json.where).toBe('computer');
  expect(opened).toEqual([f.notesApp]);

  const phoneConfirm = await open({ path: f.reportFile, kind: 'file', on: 'phone', confirm: true });
  expect(phoneConfirm.status).toBe(200);
  expect(phoneConfirm.json.opened).toBe(true);
  expect(opened).toEqual([f.notesApp, f.reportFile]);

  expect((await open({ path: f.keyFile, kind: 'file' })).status).toBe(403);
  expect((await open({ path: f.sshKey, kind: 'file' })).status).toBe(403);
  expect(opened).toEqual([f.notesApp, f.reportFile]);
});

test('quick find loads its policy from the runtime root', () => {
  const f = makeFixture();
  const policies = join(f.root, 'graphs', 'policies');
  mkdirSync(policies, { recursive: true });
  // source: #65457 — synthetic policy proves the runtime root supplies the search cap.
  writeFileSync(join(policies, 'one-box.yaml'), 'find_timeout_ms: 1500\nfind_max: 1\n');
  const script = `
    import { handleQuickFind } from ${JSON.stringify(new URL('./quick-find.ts', import.meta.url).href)};
    const response = await handleQuickFind(new Request('http://127.0.0.1/v1/quick/find?q=report'), {
      programDirs: [], fileDirs: [], systemSearch: async () => [
        { kind: 'file', name: 'report one', path: ${JSON.stringify(join(f.root, 'report-one'))}, detail: '' },
        { kind: 'file', name: 'report two', path: ${JSON.stringify(join(f.root, 'report-two'))}, detail: '' },
      ],
    });
    console.log(JSON.stringify(await response.json()));
  `;
  const child = Bun.spawnSync([process.execPath, '-e', script], {
    env: { ...process.env, ELANOUS_RUNTIME_ROOT: f.root },
    cwd: f.root,
    stdout: 'pipe', stderr: 'pipe',
  });
  expect(child.exitCode).toBe(0);
  expect(JSON.parse(child.stdout.toString())).toEqual({
    ok: true,
    items: [{ kind: 'file', name: 'report one', path: join(f.root, 'report-one'), detail: '' }],
    timedOut: false,
  });
});

test('system search timeout returns timedOut without throwing and keeps other one-box rows', async () => {
  const f = makeFixture();
  const res = await handleQuickFind(new Request('http://127.0.0.1/v1/quick/find?q=Notes'), {
    programDirs: [f.apps],
    fileDirs: [f.docs],
    timeoutMs: 10, // not-policy: fast synthetic timeout for unit test
    systemSearch: () => new Promise(() => { /* never resolves */ }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { ok: boolean; items: Array<{ kind: 'program' | 'file'; name: string; path: string; detail: string }>; timedOut: boolean };
  expect(body.ok).toBe(true);
  expect(body.timedOut).toBe(true);
  expect(body.items.map(i => i.path)).toEqual([f.notesApp]);

  const rows = oneBox('Notes', [localEntrySource([])], 10, 'Ask AI');
  expect(rows.map(r => r.id)).toEqual(['ask']);
});
