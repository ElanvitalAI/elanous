import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { last, until, world } from '../../../../apps/desktop/src/first-run-ai-list.fixture.js';
import { firstRunCodePreview, firstRunCodeRedeem } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import { grantAuditPath, grantDbPath, startGrantRehearsal } from '../../../kit/compute-grant/cli.js';
import { readSeats, seatsFile } from '../../../kit/compute-grant/client.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import type { GrantRelayHandler } from '../../../kit/compute-grant/relay-peer.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GRANT-TEST-CODE-FOR-REHEARSAL-PROOF',
  title: 'Special code shows a real success card without spending a class seat',
  async run(ctx) {
    const root = ctx.universeRoot;
    const userDataDir = join(root, 'desktop');
    // SimKit owns the network. Route the desktop requests straight to the same HTTP handler.
    const policy = loadGrantPolicy();
    let handler: GrantRelayHandler;
    const session = startGrantRehearsal(root, policy, {}, ({ relay }) => {
      handler = relay;
      return { port: policy.relay.port, stop: async () => {} };
    });
    const fetch = (url: string, init?: RequestInit) => {
      assert.equal(new URL(url).origin, session.result.delivery!.origin);
      return handler.handle(new Request(url, init));
    };
    const w = world({}, { win: true });
    const options = (relay: string | null) => ({
      fetch, relay, userDataDir, install: 'rehearsal-device', locale: 'en' as const,
      ctx: { codex: { home: root, platform: 'win32' as const, env: {}, protect: () => {} } },
    });
    w.deps.previewCode = firstRunCodePreview(options, null);
    w.deps.redeemCode = firstRunCodeRedeem(options, null);
    const started = w.setup.start();
    try {
      const [code, link] = readFileSync(session.result.delivery!.codeFile, 'utf8').trim().split('\n');
      assert.ok(code && link);
      await until(() => !!last(w).aiList);
      await w.setup.answerAiCode(link);
      assert.equal(last(w).aiList!.codeOffer?.from, 'Internal rehearsal', last(w).aiList!.error?.message ?? 'Missing rehearsal preview');
      assert.equal(readSeats(seatsFile(userDataDir)).length, 0);
      await w.setup.answerAiCodeConfirm();
      assert.equal(last(w).aiList!.code.connected, true);
      const dom = new JSDOM(readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8'),
        { runScripts: 'dangerously', beforeParse(win) { win.open = () => null; } });
      try {
        (dom.window as unknown as { renderSetup(view: object): void }).renderSetup(last(w));
        assert.equal(dom.window.document.getElementById('ai-code-result')!.hidden, false);
      } finally { dom.window.close(); }
      const seats = readSeats(seatsFile(userDataDir));
      assert.equal(seats.length, 1);
      assert.deepEqual(seats[0]!.jobs, []);
      assert.equal(seats[0]!.llm, undefined);
      assert.equal(existsSync(grantDbPath(root)), false);
      const duplicate = await firstRunCodePreview(() => ({ ...options(null), userDataDir: join(root, 'other') }), null)(link);
      assert.equal(duplicate.ok, false);
      const raw = readFileSync(grantAuditPath(root), 'utf8');
      assert.ok(!raw.includes(code) && !raw.includes(seats[0]!.token));
      const rows = raw.trim().split('\n').map(line => JSON.parse(line));
      assert.ok(rows.every(row => row.rehearsal));
      assert.deepEqual(rows.filter(row => row.outcome === 'ok' && row.grant === seats[0]!.grant).map(row => row.event),
        ['issue', 'preview', 'preview', 'redeem']);
      assert.equal(rows.at(-1).code, 'seats-full');
      ctx.recorder.event('desktop.rehearsal', { card: true, duplicate: 'seats-full' });
      return { ok: true };
    } finally {
      session.close();
      w.setup.answerAiContinue();
      await started;
    }
  },
}];
