import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureNexusRootDir, getTestStateRoot, setTestStateRoot } from '../paths.js';
import { reportPdfSurface } from './report-pdf.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function withPdfEnv<T>(fn: () => Promise<T>): Promise<T> {
  const env = {
    ELANOUS_REPORT_PDF_GCS_BUCKET: 'demo-pdf-test',
    ELANOUS_REPORT_PDF_TEST_MEMBER_IDS: 'test-member',
    GOOGLE_APPLICATION_CREDENTIALS: '/unused-demo-key',
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('ReportPdf returns the public Markdown link and caps concurrent calls per session', async () => {
  await withPdfEnv(async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'report-pdf-cap-'));
    tempDirs.push(stateRoot);
    const url = 'https://storage.googleapis.com/demo-pdf-test/members/demo/public/20261121/123456789abc.pdf';
    let uploads = 0;
    const surface = reportPdfSurface(
      undefined, { id: 'test-member', handle: 'demo' }, crypto.randomUUID(), 'PDF로 부탁해',
      async (_title, markdown, bucket, handle) => {
        expect(markdown).toContain('출처');
        expect(bucket).toBe('demo-pdf-test');
        expect(handle).toBe('demo');
        uploads++;
        return url;
      },
      stateRoot,
    )!;
    const ctx = { cwd: '/unused', signal: new AbortController().signal };
    const args = { title: '한국어 보고서', markdown: '# 요약\n- 결론\n# 출처\nhttps://example.com' };
    const fakeToken = 'ghp_' + 'TestKey'.repeat(5);
    const rejected = [
      { ...args, title: fakeToken },
      { ...args, markdown: '시험용 가짜 키 sk-' + 'test-FAKE-DO-NOT-USE-' + '0'.repeat(16) },
      { ...args, markdown: `# 출처\n- ${fakeToken.slice(0, 5)}\u200b${fakeToken.slice(5)}` },
      { ...args, markdown: '# 출처\n- /Users/demo/elanous-hq/secrets.json' },
      { ...args, markdown: '# 출처\n- file:///srv/private/report' },
    ];
    for (const report of rejected) {
      const blocked = await surface.dispatch('ReportPdf', report, ctx);
      expect(blocked).toEqual({ error: 'PDF was blocked because it contains a credential or internal path. Remove it before retrying.' });
    }
    const cancelled = await surface.dispatch('ReportPdf', args, {
      ...ctx, signal: AbortSignal.abort(),
    });
    expect(cancelled).toEqual({ error: 'PDF generation was cancelled.' });
    expect(uploads).toBe(0);
    const output = await Promise.all(Array.from({ length: 4 }, () => surface.dispatch('ReportPdf', args, ctx)));
    expect(uploads).toBe(3);
    expect(output.slice(0, 3)).toEqual(Array(3).fill({ url, markdownLink: `[PDF 다운로드](${url})` }));
    expect(output[3]).toEqual({ error: 'This demo session has reached its limit of three PDF attempts.' });
  });
});

test('FU-REPORTPDF-PERSISTENT-SESSION-CAP: session limit survives process/module restart in persistent private ledger', async () => {
  await withPdfEnv(async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'report-pdf-restart-'));
    tempDirs.push(stateRoot);
    const sessionId = crypto.randomUUID();
    const otherSessionId = crypto.randomUUID();
    const url = 'https://storage.googleapis.com/demo-pdf-test/members/demo/public/20261121/restarted.pdf';
    let uploads = 0;
    const publish = async () => {
      uploads++;
      return url;
    };
    const ctx = { cwd: '/unused', signal: new AbortController().signal };
    const args = { title: '재기동 검증', markdown: '# 요약\n- 확인' };

    // Before restart: consume 2 of 3 attempts in this session.
    const firstBoot = reportPdfSurface(undefined, { id: 'test-member', handle: 'demo' }, sessionId, 'PDF로 만들어 줘', publish, stateRoot)!;
    expect(await firstBoot.dispatch('ReportPdf', args, ctx)).toEqual({ url, markdownLink: `[PDF 다운로드](${url})` });
    expect(await firstBoot.dispatch('ReportPdf', args, ctx)).toEqual({ url, markdownLink: `[PDF 다운로드](${url})` });
    expect(uploads).toBe(2);

    // Simulate restart: import module with a fresh cache-buster query so zero module state is shared.
    const { reportPdfSurface: freshReportPdfSurface } = await import(`./report-pdf.js?restart=${crypto.randomUUID()}`);
    const restarted = freshReportPdfSurface(
      undefined, { id: 'test-member', handle: 'demo' }, sessionId, 'PDF로 만들어 줘', publish, stateRoot,
    )!;
    expect(await restarted.dispatch('ReportPdf', args, ctx)).toEqual({ url, markdownLink: `[PDF 다운로드](${url})` });
    expect(await restarted.dispatch('ReportPdf', args, ctx)).toEqual({ error: 'This demo session has reached its limit of three PDF attempts.' });
    expect(uploads).toBe(3);

    // Verify private file permissions and persisted ledger state.
    const ledgerPath = join(stateRoot, 'nexus', 'report-pdf-sessions.json');
    expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(readFileSync(ledgerPath, 'utf8')) as { schema: number; counts: Record<string, number> };
    expect(stored.schema).toBe(1);
    expect(stored.counts[JSON.stringify(['test-member', sessionId])]).toBe(3);

    // Distinct session still has its own 3 attempts.
    const separate = freshReportPdfSurface(
      undefined, { id: 'test-member', handle: 'demo' }, otherSessionId, 'PDF로 만들어 줘', publish, stateRoot,
    )!;
    expect(await separate.dispatch('ReportPdf', args, ctx)).toEqual({ url, markdownLink: `[PDF 다운로드](${url})` });
    expect(uploads).toBe(4);

    // Corrupted ledger fails closed instead of resetting counts to 0.
    writeFileSync(ledgerPath, '{not-json');
    chmodSync(ledgerPath, 0o600);
    expect(await separate.dispatch('ReportPdf', args, ctx)).toEqual({ error: 'PDF session quota ledger is unavailable.' });
    expect(uploads).toBe(4);

    // Loose file permissions (group/world accessible) fail closed.
    writeFileSync(ledgerPath, JSON.stringify({ schema: 1, counts: {} }));
    chmodSync(ledgerPath, 0o644);
    expect(await separate.dispatch('ReportPdf', args, ctx)).toEqual({ error: 'PDF session quota ledger is unavailable.' });
    expect(uploads).toBe(4);

    // Symlinked ledger file fails closed.
    const symlinkTarget = join(stateRoot, 'symlink-target.json');
    writeFileSync(symlinkTarget, JSON.stringify({ schema: 1, counts: {} }), { mode: 0o600 });
    rmSync(ledgerPath);
    symlinkSync(symlinkTarget, ledgerPath);
    expect(await separate.dispatch('ReportPdf', args, ctx)).toEqual({ error: 'PDF session quota ledger is unavailable.' });
    expect(uploads).toBe(4);

    // Symlinked nexus directory fails closed, while standard 0755 shared nexus dir initialized by ensureNexusRootDir() works.
    const nexusDir = join(stateRoot, 'nexus');
    const symlinkNexusTarget = join(stateRoot, 'symlink-nexus-target');
    mkdirSync(symlinkNexusTarget, { mode: 0o700 });
    rmSync(nexusDir, { recursive: true, force: true });
    symlinkSync(symlinkNexusTarget, nexusDir);
    expect(await separate.dispatch('ReportPdf', args, ctx)).toEqual({ error: 'PDF session quota ledger is unavailable.' });
    expect(uploads).toBe(4);

    // Real Nexus boot initialization via ensureNexusRootDir() (0755 umask shared dir) succeeds and stores 0600 ledger.
    const sharedBootRoot = mkdtempSync(join(tmpdir(), 'report-pdf-ensure-nexus-'));
    tempDirs.push(sharedBootRoot);
    const prevTestRoot = getTestStateRoot();
    setTestStateRoot(sharedBootRoot);
    try {
      ensureNexusRootDir();
      chmodSync(join(sharedBootRoot, 'nexus'), 0o755);
      const booted = reportPdfSurface(undefined, { id: 'test-member', handle: 'demo' }, crypto.randomUUID(), 'PDF로 만들어 줘', publish)!;
      expect(await booted.dispatch('ReportPdf', args, ctx)).toEqual({ url, markdownLink: `[PDF 다운로드](${url})` });
      expect(statSync(join(sharedBootRoot, 'nexus', 'report-pdf-sessions.json')).mode & 0o777).toBe(0o600);
      expect(uploads).toBe(5);
    } finally {
      setTestStateRoot(prevTestRoot ?? null);
    }

    // Cross-process concurrent callers against a shared stateRoot never exceed 3 reservations.
    const sharedRoot = mkdtempSync(join(tmpdir(), 'report-pdf-multiprocess-'));
    tempDirs.push(sharedRoot);
    const sharedSession = crypto.randomUUID();
    const moduleUrl = pathToFileURL(join(import.meta.dir, 'report-pdf.ts')).href;
    const workerScript = `
      const { reportPdfSurface } = await import(${JSON.stringify(moduleUrl)});
      const s = reportPdfSurface(undefined, { id: 'test-member', handle: 'demo' }, ${JSON.stringify(sharedSession)}, 'PDF로 만들어 줘', async () => ${JSON.stringify(url)}, ${JSON.stringify(sharedRoot)});
      const out = await s.dispatch('ReportPdf', ${JSON.stringify(args)}, { cwd: '/unused', signal: new AbortController().signal });
      console.log(JSON.stringify(out));
    `;
    const children = Array.from({ length: 5 }, () => Bun.spawn([process.execPath, '-e', workerScript], {
      env: process.env,
      stdout: 'pipe',
      stderr: 'pipe',
    }));
    const results = await Promise.all(children.map(async (proc) => {
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      expect(code, stderr).toBe(0);
      return JSON.parse(stdout.trim()) as { url?: string; error?: string };
    }));
    expect(results.filter((entry) => entry.url === url)).toHaveLength(3);
    expect(results.filter((entry) => entry.error === 'This demo session has reached its limit of three PDF attempts.')).toHaveLength(2);
    const sharedStored = JSON.parse(readFileSync(join(sharedRoot, 'nexus', 'report-pdf-sessions.json'), 'utf8')) as { counts: Record<string, number> };
    expect(sharedStored.counts[JSON.stringify(['test-member', sharedSession])]).toBe(3);
  });
});
