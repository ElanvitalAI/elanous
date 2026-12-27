import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buttonData, pollOnce, readAudience, type Menu, type PollerDeps, type TgCall } from '../../../hq/dr-bot-poller.js';
import { doorContext, type DoorPorts } from '../../../hq/dr-failover-door.js';
import type { SimWorldScenario } from '../types.js';

async function evidence(root: string, broken: boolean) {
  const home = mkdtempSync(join(root, 'dr-phone-'));
  const cfg = join(home, 'cfg');
  const dir = join(home, '.elanous-hq', 'dr');
  mkdirSync(join(dir, 'decisions'), { recursive: true });
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'config.json'), JSON.stringify({ hq: { hostName: 'control-1', standby: 'standby-1' }, telegram: { channels: [{ name: 'dr', botToken: 'sim-only', chatId: 9001, allowedUsers: [9002] }] } }));
  const now = Date.parse('2026-12-18T05:00:00Z') / 1000;
  writeFileSync(join(home, '.elanous-hq', 'lease.json'), JSON.stringify({ holder: 'office-hq', generation: 16, renewedAt: now - 3600 }));
  const runs: string[][] = [];
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const queue: unknown[] = [];
  const ports: DoorPorts = {
    now: () => now, home, env: {}, readText: p => readFileSync(p, 'utf8'), send: async () => ({ sent: true }),
    run: (cmd, args) => {
      runs.push([cmd, ...args]);
      if (cmd === 'tailscale' && args[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', MagicDNSSuffix: 'tn.example' }), stderr: '' };
      if (cmd === 'tailscale' && args[0] === 'ping') return { status: 1, stdout: '', stderr: 'timed out' };
      if (cmd === 'curl') return { status: 28, stdout: '000', stderr: '' };
      if (cmd === 'gcloud' && args[2] === 'describe') return { status: 0, stdout: 'TERMINATED\n', stderr: '' };
      if (cmd === 'python3') return { status: 0, stdout: JSON.stringify({ ok: true, messageId: 77 }), stderr: '' };
      return { status: 1, stdout: '', stderr: 'unreadable' };
    },
  };
  const tg: TgCall = async (method, body) => {
    calls.push({ method, body });
    if (method === 'sendMessage') return { ok: true, result: { message_id: 501 } };
    if (method === 'getUpdates') return { ok: true, result: queue.splice(0) };
    return { ok: true };
  };
  const { c, observe } = doorContext(['--config-dir', cfg], ports, () => {});
  const deps: PollerDeps = { c, observe, tg, audience: () => readAudience(cfg, 'dr') };
  const poll = async (update: unknown) => { queue.push(update); return pollOnce(deps, 0); };
  const initial = await poll({ update_id: 1, message: { message_id: 1, text: '/hq_move', chat: { id: 9001 }, from: { id: 9002 } } });
  const menu = JSON.parse(readFileSync(join(dir, 'hq-move-menu.json'), 'utf8')) as Menu;
  if (broken) mkdirSync(join(dir, c.dp.files.doorLedger));
  const button = (id: number) => ({ update_id: id, callback_query: { id: `q${id}`, data: buttonData(menu, 'r'), from: { id: 9002 }, message: { message_id: menu.messageId, chat: { id: 9001 } } } });
  const result = await poll(button(2));
  const notice = String(calls.filter(x => x.method === 'sendMessage').at(-1)?.body.text ?? '');
  const request = existsSync(join(dir, 'failover-request.json'));
  const retry = await poll(button(3));
  return { initial, result, notice, request, cards: runs.filter(r => r[0] === 'python3').length, used: (JSON.parse(readFileSync(join(dir, 'hq-move-menu.json'), 'utf8')) as Menu).used, retry, starts: runs.filter(r => r[0] === 'gcloud' && r[3] === 'start').length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48061', title: 'Phone request survives ledger failure without a false refusal or duplicate',
  async run(ctx) {
    const failed = await evidence(ctx.universeRoot, true);
    const normal = await evidence(ctx.universeRoot, false);
    const failures: string[] = [];
    const check = (part: string, condition: boolean, expected: unknown, observed: unknown) => {
      if (!condition) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    check('C1 partial outcome', failed.result[0] === 'request-partial', 'request-partial', failed.result);
    check('C1 existing request and card', failed.request && failed.cards === 1, [true, 1], [failed.request, failed.cards]);
    check('C1 guidance', /check.*request/i.test(failed.notice) && /card/i.test(failed.notice) && /retry/i.test(failed.notice) && !/not requested|not recorded/i.test(failed.notice), 'inspect request and card before retry', failed.notice);
    check('E1 duplicate prevention', failed.used === 'real' && failed.retry[0] === 'refused:used:real' && failed.cards === 1, ['real', 'refused:used:real', 1], [failed.used, failed.retry, failed.cards]);
    check('E1 ordinary request', normal.result[0] === 'request-sent' && normal.request && normal.cards === 1 && normal.starts === 0, ['request-sent', true, 1, 0], [normal.result, normal.request, normal.cards, normal.starts]);
    check('U1 real poller', failed.initial[0] === 'menu-sent' && normal.initial[0] === 'menu-sent', ['menu-sent', 'menu-sent'], [failed.initial, normal.initial]);
    ctx.recorder.event('corefix-48061', { failed, normal });
    return failures.length ? { ok: false, reason: 'phone request evidence', diff: failures.join('\u2028') } : { ok: true };
  },
}];
