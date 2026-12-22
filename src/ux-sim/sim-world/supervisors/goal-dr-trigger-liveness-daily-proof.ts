import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drFailoverDoorMain, DR_DOOR_POLICY, GOLDEN_POLICY_PATH, loadDoorPolicy, type DoorPorts } from '../../../hq/dr-failover-door.js';
import { kst, loadDrLadderPolicy } from '../../../hq/dr-ladder.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const lp = loadDrLadderPolicy();
const T = 1_800_000_000;
const iso = (secAgo: number) => new Date((T - secAgo) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

interface Break {
  unreadable?: string; json?: boolean;
  ladderAgeMin?: number; ladderProbes?: string; pollerInactive?: boolean; getMeFails?: boolean; vm?: string; hold?: boolean;
  goldenAgeH?: number; tailAgeMin?: number; credAgeMin?: number; standbyViewMin?: number; tailnetPeers?: string[]; noSystemctl?: boolean; noGcloud?: boolean;
}

function world(home: string, b: Break = {}) {
  const cfg = join(home, 'cfg'); const dr = join(home, '.elanous-hq', 'dr');
  mkdirSync(join(dr, 'decisions'), { recursive: true }); mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'config.json'), JSON.stringify({ hq: { hostName: 'control-1', standby: 'standby-1' } }));
  writeFileSync(join(home, '.elanous-hq', 'lease.json'), JSON.stringify({ holder: 'office-hq', generation: 16, renewedAt: T - 30 }));
  if (b.hold) writeFileSync(join(dr, 'hold'), '{}\n');
  writeFileSync(join(dr, 'ledger.jsonl'), [
    JSON.stringify({ at: kst(T - 3600).full, source: 'live', runner: 'graph', obs: { hq: { host: 'office-hq' } } }),
    JSON.stringify({ at: kst(T - (b.ladderAgeMin ?? 3) * 60).full, source: 'live', runner: 'graph',
      obs: { hq: { host: b.ladderProbes ?? 'office-hq' }, standby: { ping: true, viewAgeSec: (b.standbyViewMin ?? 5) * 60 } } }),
    JSON.stringify({ at: kst(T).full, source: 'live', runner: 'crown-button', decision: 'x' }),   // not a ladder row
  ].join('\n') + '\n');
  const calls: string[][] = []; const receipts: { messageId: number; text: string }[] = [];
  const peers = (b.tailnetPeers ?? [`${lp.promotion.cloudTarget}`, `${lp.promotion.cloudTarget}-w1`, 'office-hq'])
    .reduce<Record<string, unknown>>((acc, n, i) => { acc[`k${i}`] = { HostName: n, DNSName: `${n}.tn.example.`, Online: false, Created: new Date(Date.UTC(2026, 11, 1 + i)).toISOString() }; return acc; }, {});
  const ports: DoorPorts = {
    now: () => T, home, env: {},
    readText: (path) => {
      if (path === b.unreadable || (b.unreadable === 'ladder' && path === join(dr, 'ledger.jsonl'))) throw new Error('read denied');
      return readFileSync(path, 'utf8');
    },
    getMe: async () => ({ ok: !b.getMeFails }),
    send: async text => {
      const messageId = receipts.push({ messageId: receipts.length + 1, text });
      return { sent: true, messageId };
    },
    run: (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'tailscale' && args[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', MagicDNSSuffix: 'tn.example', Peer: peers }), stderr: '' };
      if (cmd === 'tailscale' && args[0] === 'ping') return { status: 0, stdout: 'pong', stderr: '' };
      if (cmd === 'curl') return { status: 0, stdout: '200', stderr: '' };
      if (cmd === 'systemctl') return b.noSystemctl ? { status: 127, stdout: '', stderr: 'not found' } : b.pollerInactive ? { status: 3, stdout: 'inactive\n', stderr: '' } : { status: 0, stdout: 'active\n', stderr: '' };
      if (cmd === 'gcloud' && b.noGcloud) return { status: 1, stdout: '', stderr: 'denied' };
      if (cmd === 'gcloud' && args[1] === 'instances' && args[2] === 'describe') return { status: 0, stdout: `${b.vm ?? 'TERMINATED'}\n`, stderr: '' };
      if (cmd === 'gcloud' && args[1] === 'images') return { status: 0, stdout: `elanous-hq-golden-x\t${iso((b.goldenAgeH ?? 7) * 3600)}\n`, stderr: '' };
      if (cmd === 'gcloud' && args[0] === 'storage' && args[1] === 'cat') return { status: 0, stdout: JSON.stringify({ full_at: iso(10 * 3600), incr_at: iso(2 * 3600), tail_at: iso((b.tailAgeMin ?? 15) * 60) }), stderr: '' };
      if (cmd === 'gcloud' && args[0] === 'storage' && args[1] === 'ls') return { status: 0, stdout: `      4096  ${iso(5 * 3600)}  gs://b/old\n      4096  ${iso((b.credAgeMin ?? 20) * 60)}  gs://b/new\nTOTAL: 2 objects\n`, stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected' };
    },
  };
  const lines: string[] = [];
  const run = () => drFailoverDoorMain(['liveness', '--config-dir', cfg, ...(b.json ? ['--json'] : [])], ports, l => lines.push(l));
  return { calls, receipts, lines, run, dr };
}

async function run(ctx: SimWorldScenarioContext) {
  const scenes: [string, Break][] = [
    ['ladder-fresh', { ladderAgeMin: 40 }], ['ladder-probes-holder', { ladderProbes: lp.promotion.cloudTarget }],
    ['bot-poller', { pollerInactive: true }], ['door-dry-run', { hold: true }],
    ['golden', { goldenAgeH: 50 }], ['backup', { tailAgeMin: 90 }],
    ['cred-bundle', { credAgeMin: 180 }], ['standby-view', { standbyViewMin: 90 }],
    ['tailnet-name', { tailnetPeers: [lp.promotion.cloudTarget, `${lp.promotion.cloudTarget}-stage-1797381052-71863`, `${lp.promotion.cloudTarget}-w1`] }],
  ];
  const limit = loadDoorPolicy().liveness.ladderMaxAgeMin;
  const cases: [string, Break, string[]][] = [['green', {}, []], ...scenes.map(([id, b]): [string, Break, string[]] => [id, b, [id]]),
    ['at-limit', { ladderAgeMin: limit, json: true }, []],
    ['over-limit', { ladderAgeMin: limit + 1 / 60 }, ['ladder-fresh']],
    ['getMe', { getMeFails: true }, ['bot-poller']],
    ['door-policy', { unreadable: DR_DOOR_POLICY, json: true }, []],
    ['golden-policy', { unreadable: GOLDEN_POLICY_PATH }, []],
    ['ladder-path', { unreadable: 'ladder' }, []],
    ['unmeasured', { noSystemctl: true, noGcloud: true }, []],
  ];
  const observations = [];
  for (const [name, broken, expected] of cases) {
    const w = world(join(ctx.universeRoot, name), broken);
    const rc = await w.run();
    const rows = readFileSync(join(w.dr, 'liveness.jsonl'), 'utf8').trim().split('\n');
    const r = JSON.parse(rows[0]!);
    const unsafe = w.calls.filter(c => c[0] === 'python3' || (c[0] === 'gcloud' && c.includes('start')));
    const unmeasured = r.rings.filter((x: { state: string }) => x.state === 'unmeasured').map((x: { id: string }) => x.id);
    const green = name === 'green' || name === 'at-limit';
    const missing = name === 'door-policy' ? scenes.map(([id]) => id)
      : name === 'golden-policy' ? ['golden'] : name === 'ladder-path' ? ['ladder-fresh', 'ladder-probes-holder', 'standby-view']
      : name === 'unmeasured' ? ['bot-poller', 'door-dry-run', 'golden', 'backup', 'cred-bundle'] : [];
    const receipt = w.receipts[0];
    if (receipt) ctx.recorder.event('dr.trigger-liveness.received', { name, ...receipt });
    const ok = rows.length === 1 && JSON.stringify(r.rings.map((x: { id: string }) => x.id)) === JSON.stringify(scenes.map(([id]) => id))
      && JSON.stringify(r.broken) === JSON.stringify(expected) && JSON.stringify(unmeasured) === JSON.stringify(missing)
      && w.lines.length === 1 && w.lines[0] === (broken.json ? rows[0] : r.summary)
      && r.summary.includes(green ? '9/9 ok' : missing.length ? 'unmeasured' : 'BROKEN')
      && r.command.includes('dr-failover-door.ts liveness')
      && rc === (green ? 0 : 1) && r.ok === green && w.receipts.length === (green ? 0 : 1)
      && (green ? r.card === null : r.card?.sent === true && receipt && receipt.messageId === r.card.messageId
        && [...expected, ...missing].every(id => receipt.text.includes(`• ${id}:`)))
      && unsafe.length === 0 && readdirSync(join(w.dr, 'decisions')).length === 0
      && !existsSync(join(w.dr, 'failover-request.json'));
    const obs = { name, rc, broken: r.broken, unmeasured, cards: w.receipts.length, ledgerRows: rows.length, unsafe, ok };
    observations.push(obs); ctx.recorder.event('dr.trigger-liveness.case', obs);
  }
  return observations.every(x => x.ok) ? { ok: true as const } : { ok: false as const, reason: 'dr-trigger-liveness-mismatch', diff: JSON.stringify(observations.filter(x => !x.ok)) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOAL-DR-TRIGGER-LIVENESS-DAILY-PROOF', title: 'Nine DR trigger rings, unmeasured and side-effect safety', run }];
