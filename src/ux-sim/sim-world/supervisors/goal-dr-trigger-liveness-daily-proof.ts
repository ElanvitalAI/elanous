import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { doorContext, type DoorPorts } from '../../../hq/dr-failover-door.js';
import { drLivenessMain, type GetMe } from '../../../hq/dr-failover-liveness.js';
import { kst, loadDrLadderPolicy } from '../../../hq/dr-ladder.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const lp = loadDrLadderPolicy();
const T = 1_800_000_000;
const iso = (secAgo: number) => new Date((T - secAgo) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

interface Break {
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
  const calls: string[][] = []; const sent: string[] = [];
  const peers = (b.tailnetPeers ?? [`${lp.promotion.cloudTarget}`, `${lp.promotion.cloudTarget}-w1`, 'office-hq'])
    .reduce<Record<string, unknown>>((acc, n, i) => { acc[`k${i}`] = { HostName: n, DNSName: `${n}.tn.example.`, Online: false }; return acc; }, {});
  const ports: DoorPorts = {
    now: () => T, home, env: {},
    readText: (path) => readFileSync(path, 'utf8'),
    send: async (text) => { sent.push(text); return { sent: true }; },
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
  const getMe: GetMe = async () => (b.getMeFails ? { ok: false, why: 'telegram 401 Unauthorized' } : { ok: true });
  const lines: string[] = [];
  const { c, configDir, observe } = doorContext(['--config-dir', cfg], ports, (l) => lines.push(l));
  const run = (argv: string[] = ['liveness']) => drLivenessMain(argv, c, configDir, observe, getMe);
  return { home, calls, sent, lines, run, dr };
}


async function run(ctx: SimWorldScenarioContext) {
  const scenes: [string, Break][] = [
    ['ladder-fresh', { ladderAgeMin: 40 }], ['ladder-probes-holder', { ladderProbes: lp.promotion.cloudTarget }],
    ['bot-poller', { pollerInactive: true }], ['door-dry-run', { hold: true }],
    ['golden', { goldenAgeH: 50 }], ['backup', { tailAgeMin: 90 }],
    ['cred-bundle', { credAgeMin: 180 }], ['standby-view', { standbyViewMin: 90 }],
    ['tailnet-name', { tailnetPeers: [lp.promotion.cloudTarget, `${lp.promotion.cloudTarget}-stage-1797381052-71863`, `${lp.promotion.cloudTarget}-w1`] }],
  ];
  const cases: [string, Break, string[]][] = [['green', {}, []], ...scenes.map(([id, b]): [string, Break, string[]] => [id, b, [id]]), ['unmeasured', { noSystemctl: true, noGcloud: true }, []]];
  const observations = [];
  for (const [name, broken, expected] of cases) {
    const w = world(join(ctx.universeRoot, name), broken);
    const rc = await w.run();
    const rows = readFileSync(join(w.dr, 'liveness.jsonl'), 'utf8').trim().split('\n');
    const r = JSON.parse(rows[0]!);
    const unsafe = w.calls.filter(c => c[0] === 'python3' || (c[0] === 'gcloud' && c.includes('start')));
    const unmeasured = r.rings.filter((x: { state: string }) => x.state === 'unmeasured').map((x: { id: string }) => x.id);
    const ok = rows.length === 1 && r.rings.length === 9 && JSON.stringify(r.broken) === JSON.stringify(expected)
      && rc === (name === 'green' ? 0 : 1) && r.ok === (name === 'green') && w.sent.length === (expected.length ? 1 : 0)
      && (expected.length ? w.sent[0].includes(expected[0]!) && r.card?.sent === true : r.card === null)
      && (name !== 'green' || r.rings.every((x: { state: string }) => x.state === 'ok'))
      && (name !== 'unmeasured' || ['bot-poller', 'door-dry-run', 'golden', 'backup', 'cred-bundle'].every(id => unmeasured.includes(id)))
      && unsafe.length === 0 && readdirSync(join(w.dr, 'decisions')).length === 0
      && !existsSync(join(w.dr, 'failover-request.json'));
    const obs = { name, rc, broken: r.broken, unmeasured, cards: w.sent.length, ledgerRows: rows.length, unsafe, ok };
    observations.push(obs); ctx.recorder.event('dr.trigger-liveness.case', obs);
  }
  return observations.every(x => x.ok) ? { ok: true as const } : { ok: false as const, reason: 'dr-trigger-liveness-mismatch', diff: JSON.stringify(observations.filter(x => !x.ok)) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOAL-DR-TRIGGER-LIVENESS-DAILY-PROOF', title: 'Nine DR trigger rings, unmeasured and side-effect safety', run }];
