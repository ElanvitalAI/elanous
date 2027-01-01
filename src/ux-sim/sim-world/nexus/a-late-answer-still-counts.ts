// Partial evidence: confirmation audit emission through the shipped tools route.
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { createECDH, randomBytes } from 'node:crypto';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import { fingerPhone } from './finger-phone.js';
import { gateOf } from './phone-key.js';
import { join } from 'node:path';
import { ensureAdminToken } from '../../../auth/token-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-LATE-ANSWER-STILL-COUNTS',
  title: 'Confirmation audit does not retain the question',
  async run(ctx) {
    const root = ctx.universeRoot;
    const owner = ensureAdminToken({ configDir: root });
    const { gate, login, end } = gateOf(root, { phone_notices: 'on' });
    const server = Bun.spawn([process.execPath, join(import.meta.dir, 'support/program-asks-daemon.ts')], {
      cwd: root,
      env: { ...process.env, HOME: root, ELANOUS_DIR: root, ELANOUS_CONFIG_DIR: undefined, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_TOOL_CWD: root, SCENE_PORT: String(42_000 + randomBytes(2).readUInt16BE() % 8_000), SCENE_CLOCK: '1' },
      stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
    });
    let port = 0;
    void (async () => { let rest = ''; for await (const chunk of server.stdout) { const lines = (rest + Buffer.from(chunk).toString()).split('\n'); rest = lines.pop()!; for (const line of lines) if (line.startsWith('@@ready ')) port = JSON.parse(line.slice(8)).port; } })();
    void (async () => { for await (const _ of server.stderr) { /* drain */ } })();
    try {
      const deadline = Date.now() + 60_000;
      while (!port && Date.now() < deadline && server.exitCode === null) await Bun.sleep(50); // wait-reason: daemon startup
      assert.ok(port, 'daemon did not start');
      const r = await fetch(`http://127.0.0.1:${port}/v1/tools/scene-confirm/call`, { method: 'POST', headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' }, body: JSON.stringify({ args: { prompt: 'private question', detail: 'private detail', delivery: 'no-such-channel' } }) });
      const body = await r.json() as { ok: boolean; result: { answer: boolean; channel: string } };
      assert.equal(body.ok, true);
      assert.equal(body.result.answer, false);
      assert.equal(body.result.channel, 'all-failed');
      let text = '';
      for (let i = 0; i < 100; i++) { try { text = await readFile(join(root, 'hitl-log.jsonl'), 'utf8'); if (text) break; } catch {} await Bun.sleep(20); } // wait-reason: audit writes asynchronously
      const row = JSON.parse(text.trim());
      assert.equal(row.prompt, '[redacted]');
      assert.equal(row.detail, undefined);
      assert.equal(text.includes('private question'), false);
      assert.equal(text.includes('private detail'), false);

      const send = async (url: string, headers: Record<string, string>, data?: unknown) => {
        const response = await fetch(url, { method: data === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
        return { status: response.status, body: await response.json() as any };
      };
      const from = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' };
      const claim = await send(gate + PHONE_CLAIM_PATH, from, { code: makePhoneInvite({ dir: root, headquarters: true }).code, device: 'Duo', finger: fingerPhone().given });
      assert.equal(claim.status, 200);
      const headers = { ...from, authorization: `Bearer ${claim.body.token}`, 'user-agent': 'Elanous/12 CFNetwork/3860 Darwin/27.2.0' };
      const key = createECDH('prime256v1'); key.generateKeys();
      const subscribed = await send(`${gate}/v1/push/subscribe`, headers, { subscription: { endpoint: `apple:${'0c'.repeat(32)}`, keys: { p256dh: key.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } }, kind: 'phone', lang: 'ko', label: 'Duo', zone: 'Asia/Seoul' });
      assert.equal(subscribed.status, 201);
      const pending = send(`http://127.0.0.1:${port}/v1/tools/scene-confirm/call`, { authorization: `Bearer ${owner}` }, { args: { prompt: 'Continue after meeting?', reversible: true, phoneWaitMs: 3_600_000 } });
      let item: any;
      for (let i = 0; i < 200; i++) {
        const list = await send(`${gate}/v1/graph-approvals`, headers);
        item = list.body.items?.find((one: any) => one.message === 'Continue after meeting?');
        if (item) break;
        await Bun.sleep(50); // wait-reason: the phone question is published asynchronously
      }
      assert.ok(item, 'phone question was not published');
      server.stdin.write('3000000\n'); server.stdin.flush();
      await Bun.sleep(100); // wait-reason: the played clock reaches the daemon before the answer
      const answered = await send(`${gate}/v1/graph-approvals/${item.graphId}/${item.runId}`, headers, { decision: 'approved', nodeId: item.nodeId, since: item.since, owner: 'checked' });
      assert.equal(answered.status, 200);
      const resumed = await pending;
      assert.equal(resumed.body.ok, true);
      assert.equal(resumed.body.result.answer, true);
      assert.equal(resumed.body.result.channel, 'phone');
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'A-LATE-ANSWER-STILL-COUNTS'); }
    finally { server.kill('SIGKILL'); await server.exited; end(); }
  },
}];
