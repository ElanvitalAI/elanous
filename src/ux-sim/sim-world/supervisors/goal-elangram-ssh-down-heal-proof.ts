// Partial evidence: local probe failures and offline-host handoff through the guardian ladder.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { failureClassOf, hostDownAging, hostObservation, isTransportFail, liveHostHealthTick, loadHostObservationPolicy, recordHostObservations, selfProbe } from '../../../kit/host-liveness/observations.js';
import { loadHostHealPolicy, runHostHeal, runLiveHealBatch, tcpAfterOf, type HealPorts } from '../../../kit/host-liveness/host-heal-act.js';
import { liveCoverPorts, loadSuperCoverPolicy, superCoverTick, type CoverPorts } from '../../../kit/elan-organ/super-cover.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import type { OwedRx } from '../../../kit/elan-organ/rx-actor.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { WorldHostObservationEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELANGRAM-SSH-DOWN-HEAL-PROOF',
  title: 'Local SSH errors and an offline host follow distinct guardian paths',
  async run(ctx) {
    const policy = loadHostObservationPolicy();
    const now = new Date('2026-12-18T00:00:00Z');
    const probe = (code: string, tailnet: 'online' | 'offline') => selfProbe('elangram', policy, now, {
      tailnet: () => tailnet, lanIp: () => null,
      ssh: (() => ({ status: null, stderr: '', error: Object.assign(new Error('spawn failed'), { code }) })) as never,
    }).find(row => row.signal === 'ssh')!;
    const broken = probe('ENOENT', 'offline');
    const timeout = probe('ETIMEDOUT', 'online');
    const offline = selfProbe('elangram', policy, now, {
      tailnet: () => 'offline', lanIp: () => null,
      ssh: (() => ({ status: 255, stderr: 'port 22: Connection timed out' })) as never,
    });
    const events: { event: string }[] = [...offline];
    const hands: string[] = [];
    let rx: OwedRx | null = null;
    const ports: HealPorts = {
      reup: () => ({ ok: false, detail: 'no LAN path' }),
      routeAway: () => ({ ok: false, detail: 'not called' }),
      delegate: (host, due, why) => {
        hands.push(`${host} ${due} ${why}`);
        rx = { kind: 'rx', id: `host-heal:${host}:delegate:2026-12-18`, elan: 'HOST-LIVENESS', kpi: 'host_health', symptom: `${host} down — ${why}`,
          actor: 'RES', door: 'host-heal delegate', due, verify: `probe:host-health:${host}=ready`, succession: [], step: 0,
          status: 'open', at: now.toISOString(), organ: 'guardian' };
        return true;
      },
      record: rows => { events.push(...rows); },
    };
    const ssh = offline.find(row => row.signal === 'ssh')!;
    const cls = failureClassOf(ssh);
    const run = () => runHostHeal({ now, stateRoot: ctx.universeRoot, policy: loadHostHealPolicy(), downHealth: 'down', events, ports,
      hosts: [{ host: 'elangram', health: 'down', downSince: now.toISOString(), lanAddress: null,
        evidence: cls ? { class: cls, alt: 'none', at: ssh.at } : null }] });
    const first = run(); const second = run();
    const lanProbe = selfProbe('windows-sim', policy, now, {
      tailnet: () => 'offline', lanIp: () => '192.168.7.25',
      ssh: ((_cmd: string, args: string[]) => args.some(a => a.startsWith('HostName='))
        ? { status: 0, stderr: '' } : { status: 255, stderr: 'port 22: Connection timed out' }) as never,
    }).find(row => row.signal === 'ssh')!;
    const attempts: string[] = []; const lanEvents: { event: string }[] = [];
    const lanRun = runHostHeal({ now, stateRoot: ctx.universeRoot + '/lan', policy: loadHostHealPolicy(), downHealth: 'down', events: lanEvents,
      ports: { ...ports, reup: (host, lan) => { attempts.push(`${host} ${lan}`); return { ok: false, detail: 'repair failed' }; },
        record: rows => { lanEvents.push(...rows); } },
      hosts: [{ host: 'windows-sim', health: 'down', downSince: now.toISOString(), lanAddress: null,
        evidence: { class: 'tailnet-offline', alt: /alt=(\S+)/u.exec(lanProbe.detail ?? '')?.[1] ?? null, at: lanProbe.at } }] });
    const lanHands: string[] = [];
    const lanNext = runHostHeal({ now: new Date('2026-12-18T00:01:00Z'), stateRoot: ctx.universeRoot + '/lan', policy: loadHostHealPolicy(), downHealth: 'down', events: lanEvents,
      ports: { ...ports, delegate: (_host, _due, why) => { lanHands.push(why); return true; }, record: rows => { lanEvents.push(...rows); } },
      hosts: [{ host: 'windows-sim', health: 'down', downSince: now.toISOString(), lanAddress: null,
        evidence: { class: 'tailnet-offline', alt: /alt=(\S+)/u.exec(lanProbe.detail ?? '')?.[1] ?? null, at: lanProbe.at } }] });
    const cards: string[] = [];
    const coverPorts: CoverPorts = {
      subs: () => [], stalled: () => false, escalatedAt: () => null, owedBy: () => [], delegateRows: () => rx ? [rx] : [],
      flow: () => null, subLevers: () => [], subLeverHour: () => ({ refused: null, pulls: 0 }), notePull: () => {},
      relaunch: () => ({ ok: false, why: 'not available' }), direct: () => () => ({ ok: false, why: 'no reachable repair path' }),
      authority: () => ({ owner: 'GUARDIAN', perHourMax: 4, undo: 'none' }),
      card: (_to, _from, _key, body) => { cards.push(body); return true; }, upOf: () => 'OP', cardRow: () => true, cardPending: () => true,
    };
    const cover = () => superCoverTick({ stateRoot: ctx.universeRoot, super: 'GUARDIAN', now: new Date('2026-12-18T00:31:00Z'),
      policy: loadSuperCoverPolicy(), ports: coverPorts });
    cover(); cover();
    const verificationEvents = [{ ...timeout, at: '2026-12-18T00:00:01.000Z' }, { ...broken, at: '2026-12-18T00:00:02.000Z' }];
    const checks = [broken.detail?.includes('class=probe-command-failed') === true, isTransportFail(broken, policy) === false,
      timeout.detail?.includes('class=tailnet-tcp-blocked') === true, isTransportFail(timeout, policy) === true,
      offline[1]?.detail?.includes('class=tailnet-offline') === true,
      first[0]?.step === 'delegate' && first[0]?.ok === true, second[0]?.step === null,
      hands.length === 1 && hands[0]?.includes('power button') === true && hands[0]?.includes('Wake unavailable/unmeasured') === true,
      cards.length === 1 && cards[0]?.includes('power button') === true && cards[0]?.includes('Wake unavailable/unmeasured') === true,
      tcpAfterOf(verificationEvents, 'elangram')(now) === null,
      lanProbe.detail?.includes('alt=lan-ok(192.168.7.25)') === true && lanRun[0]?.step === 'reup' && lanRun[0]?.ok === false && attempts.join(',') === 'windows-sim 192.168.7.25',
      lanNext[0]?.step === 'delegate' && lanHands[0]?.includes('power on (LAN SSH answered)') === true && lanHands[0]?.includes('reup attempt failed') === true];
    ctx.recorder.event('probe-failure', { checks, first, second });

    const shippedRoot = mkdtempSync(join(ctx.universeRoot, 'shipped-'));
    try {
      const ledgerPath = resourceLedgerPath(shippedRoot);
      const t0 = new Date('2026-12-18T01:00:00.000Z');
      const atMin = (m: number) => new Date(t0.getTime() + m * 60_000);
      writeHost({ op: 'add', host: 'elangram', kind: 'host', by: 'GUARDIAN', reason: 'sim-seed', health: 'ready', roles: ['worker'] }, { ledgerPath, now: t0 });
      const timeoutProbe = (at: Date) => selfProbe('elangram', policy, at, {
        tailnet: () => 'offline',
        lanIp: () => '192.168.7.25',
        ssh: ((_cmd: string, args: string[]) => args.some(a => a.startsWith('HostName='))
          ? { status: 0, stderr: '' }
          : { status: 255, stderr: 'port 22: Connection timed out' }) as never,
      });
      liveHostHealthTick(atMin(1), { ledgerPath, stateRoot: shippedRoot, leases: [], probe: () => timeoutProbe(atMin(1)) });
      recordHostObservations([
        hostObservation({ host: 'elangram', signal: 'ssh', ok: false, rc: 255, source: 'ssh-check', by: 'GUARDIAN', at: atMin(2).toISOString(), detail: 'port 22: Connection timed out' }),
        hostObservation({ host: 'elangram', signal: 'ssh', ok: false, rc: 255, source: 'ssh-check', by: 'GUARDIAN', at: atMin(3).toISOString(), detail: 'port 22: Connection timed out' }),
      ], ledgerPath);
      const downTick = liveHostHealthTick(atMin(4), { ledgerPath, stateRoot: shippedRoot, leases: [], probe: () => timeoutProbe(atMin(4)) });
      const downFacts = resourceFacts({ ledgerPath, fresh: true, now: atMin(4) }).hosts.find(h => h.host === 'elangram');
      const downLedger: readonly { event: string }[] = readResourceLedger(ledgerPath);
      const downObs = downLedger.filter((e): e is WorldHostObservationEvent => e.event === 'world-host-observation');
      const tailnetObs = downObs.filter(e => e.host === 'elangram' && e.signal === 'tailnet');
      const sshTimeoutObs = downObs.filter(e => e.host === 'elangram' && e.signal === 'ssh' && !e.ok);

      const reupCalls: string[] = [];
      const reupRes = runLiveHealBatch({ stateRoot: shippedRoot, ledgerPath, now: atMin(4), downAging: downTick.downAging ?? [], probes: [], post: () => null }, (_host, lan) => {
        reupCalls.push(lan);
        return { status: 255, stdout: '', stderr: 'tailnet reup failed' };
      });
      const agingAfterReup = hostDownAging([{ host: 'elangram', health: 'down', reason: null, hq: false }], readResourceLedger(ledgerPath), [], policy, atMin(5));
      const mails: Array<{ key: string; to: string; body: string }> = [];
      const delegateRes = runLiveHealBatch({ stateRoot: shippedRoot, ledgerPath, now: atMin(5), downAging: agingAfterReup, probes: [], post: (key, to, body) => { mails.push({ key, to, body }); return 1; } });
      const rxRows = readRx(rxPath(shippedRoot, 'guardian', {}, loadElanLedgerPolicy()));
      const delegateRx = rxRows.find(r => r.id.startsWith('host-heal:elangram:delegate:'));

      const shippedCards: string[] = [];
      const coverAt = (at: Date) => superCoverTick({
        stateRoot: shippedRoot,
        super: 'GUARDIAN',
        now: at,
        policy: loadSuperCoverPolicy(),
        ports: {
          ...liveCoverPorts(shippedRoot, at, { ledgerPath, reup: () => ({ ok: false, detail: 'repair impossible' }) }),
          subs: () => [],
          owedBy: () => [],
          card: (_to, _from, _key, body) => { shippedCards.push(body); return true; },
        },
      });
      coverAt(atMin(35));
      coverAt(atMin(56));

      liveHostHealthTick(atMin(59), { ledgerPath, stateRoot: shippedRoot, leases: [], probe: () => timeoutProbe(atMin(59)) });
      const reconciledFacts = resourceFacts({ ledgerPath, fresh: true, now: atMin(59) }).hosts.find(h => h.host === 'elangram');

      const recoverRoot = join(shippedRoot, 'recover');
      const recoverLedger = resourceLedgerPath(recoverRoot);
      writeHost({ op: 'add', host: 'windows-sim', kind: 'host', by: 'GUARDIAN', reason: 'sim-seed', health: 'ready', roles: ['worker'] }, { ledgerPath: recoverLedger, now: t0 });
      const simTimeoutProbe = (at: Date) => selfProbe('windows-sim', policy, at, {
        tailnet: () => 'offline',
        lanIp: () => '192.168.7.25',
        ssh: ((_cmd: string, args: string[]) => args.some(a => a.startsWith('HostName='))
          ? { status: 0, stderr: '' }
          : { status: 255, stderr: 'port 22: Connection timed out' }) as never,
      });
      liveHostHealthTick(atMin(1), { ledgerPath: recoverLedger, stateRoot: recoverRoot, leases: [], probe: () => simTimeoutProbe(atMin(1)) });
      recordHostObservations([
        hostObservation({ host: 'windows-sim', signal: 'ssh', ok: false, rc: 255, source: 'ssh-check', by: 'GUARDIAN', at: atMin(2).toISOString(), detail: 'port 22: Connection timed out' }),
        hostObservation({ host: 'windows-sim', signal: 'ssh', ok: false, rc: 255, source: 'ssh-check', by: 'GUARDIAN', at: atMin(3).toISOString(), detail: 'port 22: Connection timed out' }),
      ], recoverLedger);
      const recoverDownTick = liveHostHealthTick(atMin(4), { ledgerPath: recoverLedger, stateRoot: recoverRoot, leases: [], probe: () => simTimeoutProbe(atMin(4)) });
      const okProbe = (at: Date) => selfProbe('windows-sim', policy, at, {
        tailnet: () => 'online',
        lanIp: () => '192.168.7.25',
        ssh: (() => ({ status: 0, stderr: '' })) as never,
      });
      liveHostHealthTick(atMin(5), { ledgerPath: recoverLedger, stateRoot: recoverRoot, leases: [], probe: () => okProbe(atMin(5)) });
      const recoverTick = liveHostHealthTick(atMin(6), { ledgerPath: recoverLedger, stateRoot: recoverRoot, leases: [], probe: () => okProbe(atMin(6)) });
      const recoveredFacts = resourceFacts({ ledgerPath: recoverLedger, fresh: true, now: atMin(6) }).hosts.find(h => h.host === 'windows-sim');
      const finalLedger = readResourceLedger(recoverLedger);
      const recoveredCognition = finalLedger.some(e => e.event === 'world-host-cognition' && e.host === 'windows-sim' && e.changeKey?.startsWith('host-health:windows-sim:ready:') && e.result === 'acted');

      const shippedChecks = [
        tailnetObs.length >= 1 && tailnetObs.at(-1)?.ok === false && tailnetObs.at(-1)?.detail === 'tailnet offline',
        sshTimeoutObs.some(e => e.detail?.includes('class=tailnet-offline') === true && e.detail?.includes('alt=lan-ok(192.168.7.25)') === true && e.detail?.includes('port 22: Connection timed out') === true),
        downTick.applied.some(t => t.host === 'elangram' && t.from === 'ready' && t.to === 'down'),
        downFacts?.source === 'ledger' && downFacts.registryHealth === 'down' && downFacts.health === 'unhealthy',
        reupCalls.length === 1 && reupCalls[0] === '192.168.7.25' && reupRes[0]?.step === 'reup' && reupRes[0]?.ok === false,
        delegateRes[0]?.step === 'delegate' && delegateRes[0]?.ok === true && delegateRx?.symptom?.includes('power on (LAN SSH answered)') === true && delegateRx?.symptom?.includes('LAN reachable') === true && delegateRx?.symptom?.includes('Wake unavailable/unmeasured') === true && delegateRx?.symptom?.includes('reup attempt failed') === true,
        shippedCards.length === 1 && shippedCards[0]?.includes('power button') === true && shippedCards[0]?.includes('power on (LAN SSH answered)') === true && shippedCards[0]?.includes('LAN reachable') === true && shippedCards[0]?.includes('Wake unavailable/unmeasured') === true && shippedCards[0]?.includes('reup attempt failed') === true,
        reconciledFacts?.registryHealth === 'standby',
        recoverDownTick.applied.some(t => t.host === 'windows-sim' && t.from === 'ready' && t.to === 'down') && recoverTick.applied.some(t => t.host === 'windows-sim' && t.from === 'down' && t.to === 'ready'),
        recoveredCognition && recoveredFacts?.registryHealth === 'ready' && recoveredFacts?.health === 'healthy',
      ];
      ctx.recorder.event('shipped-elangram-ssh-down-heal', { shippedChecks, reupCalls, shippedCardsCount: shippedCards.length, downFactsHealth: downFacts?.registryHealth, reconciledFactsHealth: reconciledFacts?.registryHealth, recoveredFactsHealth: recoveredFacts?.registryHealth });
      return checks.every(Boolean) && shippedChecks.every(Boolean)
        ? { ok: true }
        : { ok: false, diff: `probe failure checks: ${checks.join(',')} | shipped entry checks: ${shippedChecks.join(',')}` };
    } finally {
      resetResourceFactsCache();
      rmSync(shippedRoot, { recursive: true, force: true });
    }
  },
}];
