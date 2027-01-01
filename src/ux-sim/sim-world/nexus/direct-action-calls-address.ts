import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideGraphApproval } from '../../../graph-runner/runner.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { wakeActions } from '../../../nexus/api/actions.js';
import { eventRulePolicy } from '../../../event-rules/policy.js';
import type { DirectOwnCall, OwnCallResult } from '../../../actions/own-calls.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as vault } from './ACTION-CALLS-MY-ADDRESS.js';
import { shareWorld } from './share-needs-the-key.js';

const action = (id: string, address: string) => `version: action@1\nid: ${id}\ntitle: { ko: 창고에 알림, en: Notify warehouse }\nkind: send-out\nrun:\n  address: ${address}\n  method: POST\n  fixed: { event: shipment }\n  inputs: [order]\n  secretHeaders: { authorization: warehouse-token }\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DIRECT-ACTION-CALLS-ADDRESS',
  title: 'An action calls my address only after my yes',
  async run(ctx) {
    const calls: DirectOwnCall[] = [], sent: DirectOwnCall[] = [];
    const ownCall = async (approved: DirectOwnCall): Promise<OwnCallResult> => {
      calls.push(approved);
      const host = new URL(approved.url).hostname;
      if (host === 'private.example.com') return { ok: false, error: 'address' };
      if (host === 'redirect.example.com') return { ok: false, error: 'redirect' };
      sent.push(approved);
      return { ok: true, status: 202, firstLine: 'accepted' };
    };
    const world = await shareWorld(ctx.universeRoot, undefined, undefined, {}, { actionOwnCall: ownCall });
    const root = effectiveInstanceRoot(), folder = join(nexusRootDir(), 'actions');
    const fail = (what: string) => simWorldFailure(what, 'DIRECT-ACTION-CALLS-ADDRESS');
    const headers = { authorization: `Bearer ${world.key}` };
    const press = async (id: string, withValues: Record<string, string>) => {
      const response = await fetch(`${world.own}/v1/actions/run`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'accept-language': 'ko' }, body: JSON.stringify({ action: id, with: { values: withValues } }) });
      return { response, body: await response.json() as { ask?: { runId: string; question: string }; error?: string } };
    };
    const approve = async (runId: string) => {
      decideGraphApproval('action-run', runId, 'approved', 'sim-user', root);
      wakeActions({ root, work: () => '', ownCall });
      await Bun.sleep(eventRulePolicy().look_ms + 50); // wait-reason: allow the approval worker's policy interval and scheduling margin; source: #63847
    };
    try {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'warehouse.yaml'), action('warehouse', 'https://hooks.example.com/notify'));
      writeFileSync(join(folder, 'private-host.yaml'), action('private-host', 'https://private.example.com/notify'));
      writeFileSync(join(folder, 'redirect-host.yaml'), action('redirect-host', 'https://redirect.example.com/notify'));
      writeFileSync(join(folder, 'literal-private.yaml'), action('literal-private', 'https://127.0.0.1/notify'));

      const listResponse = await fetch(`${world.own}/v1/actions`, { headers });
      const list = await listResponse.json() as { actions?: { id: string; kind: string }[] };
      if (listResponse.status !== 200) return fail(`action list: expected 200, saw ${listResponse.status}`);
      const warehouse = list.actions?.find((item) => item.id === 'warehouse');
      if (warehouse?.kind !== 'send-out') return fail(`configured address action: expected send-out, saw ${JSON.stringify(warehouse ?? null)}`);
      if (list.actions?.some((item) => item.id === 'literal-private')) return fail('literal private address was accepted');

      const before = await press('warehouse', { order: 'order-42' });
      if (before.response.status !== 409 || calls.length !== 0) return fail(`before yes: expected 409 and 0 outside calls, saw ${before.response.status} and ${calls.length}`);
      const ask = before.body.ask;
      if (!ask || !ask.question.includes('hooks.example.com') || !ask.question.includes('order') || ask.question.includes('order-42') || ask.question.includes('Bearer')) return fail(`approval question did not show only host and names: ${JSON.stringify(ask?.question ?? null)}`);
      await approve(ask.runId);
      if (sent.length !== 1) return fail(`after yes: expected 1 outside call, saw ${sent.length}`);
      const sentCall = sent[0]!;
      if (sentCall.url !== 'https://hooks.example.com/notify' || sentCall.method !== 'POST' || sentCall.body !== JSON.stringify({ event: 'shipment', order: 'order-42' }) || sentCall.secretHeaders?.authorization !== 'warehouse-token') return fail(`exact destination and values mismatch: ${JSON.stringify({ url: sentCall.url, method: sentCall.method, body: sentCall.body, secret: sentCall.secretHeaders })}`);
      const recordFiles = existsSync(join(root, 'action-records')) ? readFileSync(join(root, 'action-records', `${ask.runId}.json`), 'utf8') : '';
      if (!recordFiles.includes('202') || !recordFiles.includes('accepted') || recordFiles.includes('order-42') || recordFiles.includes('Bearer')) return fail('action record exposed input or secret, or missed response summary');

      for (const [id, error] of [['private-host', 'address'], ['redirect-host', 'redirect']] as const) {
        const rejected = await press(id, { order: 'order-43' });
        if (rejected.response.status !== 409 || !rejected.body.ask) return fail(`${id}: expected approval ask`);
        await approve(rejected.body.ask.runId);
        const record = readFileSync(join(root, 'action-records', `${rejected.body.ask.runId}.json`), 'utf8');
        if (!record.includes(`\"error\":\"${error}\"`)) return fail(`${id}: expected ${error} record`);
      }
      if (sent.length !== 1) return fail(`rejected calls sent data: ${sent.length}`);
      return { ok: true };
    } finally {
      world.stop();
    }
  },
}, {
  id: 'GOAL-LAND-REPAIR-63847-PROOF',
  title: 'Both approved address action doors work alongside one another',
  async run(ctx) {
    for (const [name, scene] of [['direct', simWorldScenarios[0]!], ['vault', vault[0]!]] as const) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scene.run({ ...ctx, universeRoot });
      if (!result.ok) return simWorldFailure(`${name} address action passes`, JSON.stringify(result));
    }
    return { ok: true };
  },
}];
