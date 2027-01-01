import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { flushCrashQueue, type ErrorReportDeps } from '../../../error-report/report.js';
import { serviceFileStatusLine } from '../../../nexus/runtime.js';
import { recordServiceFallback, runServiceFile, serviceFile, serviceFileFallback, SERVICE_FILE, SERVICE_READY } from '../../../version/service-file.js';
import type { SimWorldScenario } from '../types.js';

const argv = ['bun', 'elanous.mjs', 'nexus', 'run'];
type Globals = { __elnService?: string; __elnServiceTry?: () => void; __elnServiceFallback?: boolean };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-SERVICE-FALLBACK-IS-SAID',
  title: 'A failed service file falls back visibly and reports only through consented diagnostics',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'service-fallback-scene-'));
    const globals = globalThis as Globals;
    const saved = { ...globals };
    const calls: unknown[] = [];
    try {
      for (const consented of [true, false]) {
        const pack = join(root, consented ? 'yes' : 'no');
        const config = join(pack, 'config');
        mkdirSync(join(pack, 'service'), { recursive: true });
        const body = 'throw Object.assign(new Error("Alice C:\\\\Users\\\\Alice\\\\private token=abcdefghijklmnop"), { code: "EACCES" });';
        writeFileSync(join(pack, SERVICE_FILE), body);
        writeFileSync(join(pack, SERVICE_READY), JSON.stringify({ bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') }));
        const bin = join(pack, 'bin');
        delete globals.__elnServiceFallback;
        for (let i = 0; i < 3; i++) {
          delete globals.__elnService;
          const file = serviceFile(bin, argv, {});
          assert.ok(file, `start ${i + 1} must use the service file`);
          await assert.rejects(runServiceFile(bin, `${file}?start=${i}`, argv));
        }
        delete globals.__elnService;
        assert.equal(serviceFile(bin, argv, {}), null);
        assert.equal(serviceFileFallback(), true);
        assert.match(serviceFileStatusLine({ serviceFileFallback: true }) ?? '', /running from source/);
        const deps: ErrorReportDeps = {
          configDir: () => config,
          settings: () => ({ enabled: true, consented, identity: true, email: 'alice@example.test' }),
          enabledByEnvironment: () => true,
          fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
            calls.push(JSON.parse(String(init?.body)));
            return Response.json({ reportId: 'sim' }, { status: 202 });
          }) as typeof fetch,
        };
        await recordServiceFallback(bin, deps);
        await recordServiceFallback(bin, deps);
        const files = readdirSync(join(config, 'crash'));
        assert.equal(files.length, 1, 'exactly one diagnostic per fallback');
        const record = readFileSync(join(config, 'crash', files[0]!), 'utf8');
        assert.doesNotMatch(record, /Alice|abcdefghijklmnop|Users/);
        assert.match(record, /permission denied/);
        if (!consented) assert.equal(JSON.parse(record).consented, false);
        const before = calls.length;
        const result = await flushCrashQueue(deps);
        assert.equal(result.sent, consented ? 1 : 0);
        assert.equal(calls.length - before, consented ? 1 : 0);
        assert.doesNotMatch(JSON.stringify(calls), /Alice|alice@example|abcdefghijklmnop|Users/);
      }
      // Power loss leaves only the count: it is not evidence that the file is healthy or broken.
      const pack = join(root, 'poweroff');
      mkdirSync(join(pack, 'service'), { recursive: true });
      const body = 'export {}';
      writeFileSync(join(pack, SERVICE_FILE), body);
      writeFileSync(join(pack, SERVICE_READY), JSON.stringify({ bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') }));
      writeFileSync(join(pack, 'service/tries'), '3');
      delete globals.__elnService;
      delete globals.__elnServiceFallback;
      assert.equal(serviceFile(join(pack, 'bin'), argv, {}), null);
      const config = join(pack, 'config');
      await recordServiceFallback(join(pack, 'bin'), { configDir: () => config, settings: () => ({ enabled: true, consented: true, identity: false }), enabledByEnvironment: () => true });
      const files = readdirSync(join(config, 'crash'));
      assert.equal(files.length, 1);
      const record = readFileSync(join(config, 'crash', files[0]!), 'utf8');
      assert.match(record, /cause unknown/);
      assert.doesNotMatch(record, /nothing was wrong|healthy/i);
      return { ok: true };
    } finally {
      for (const key of ['__elnService', '__elnServiceTry', '__elnServiceFallback'] as const) {
        if (saved[key] === undefined) delete globals[key];
        else (globals as Record<string, unknown>)[key] = saved[key];
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
