// `eln loop homeostasis …` — the doors of the homeostasis kit (CORE-ELAN-DUTY-SLA-RECOVERY). The same functions run from the graph
// recipes (src/kit/homeostasis/nodes.ts) and from a person's shell (the commands the cards print).
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';

const print = (v: unknown, json: boolean | undefined, text: string): void => console.log(json ? JSON.stringify(v, null, 1) : text);

export async function runOuter(as: string, json?: boolean): Promise<import('./outer.js').OuterReport> {
  const [{ outerPass }, live, spec] = await Promise.all([import('./outer.js'), import('./live.js'), import('./spec.js')]);
  const { policy, errors } = spec.parseKitPolicy(spec.readKitPolicyRaw());
  if (!policy) throw new Error(`graphs/policies/homeostasis.yaml: ${errors.join(' · ')}`);
  const watched = policy.ring[as.toUpperCase()];
  if (!watched) throw new Error(`${as}: not a watcher in homeostasis.yaml ring (${Object.keys(policy.ring).join(', ')})`);
  const stateRoot = live.liveStateRoot();
  const r = outerPass(as.toUpperCase(), watched, policy, live.outerPorts(stateRoot, policy));
  // ③ the off-HQ probe push rides the OP watcher's pass
  if (as.toUpperCase() === 'OP') { const { probePush } = await import('./probe-live.js'); (r as { probe?: string }).probe = probePush(stateRoot, policy).line; }
  await live.flushCards();
  if (json !== undefined) print(r, json, [`homeostasis outer as ${r.as} · ${r.at}`, ...r.rows.map(x => `  ${x.agent}/${x.duty}\t${x.state}\t${x.rung}\t${x.actions.join(',') || '-'}\t${x.line}`), ...r.inner.map(l => `  inner ${l}`), ...r.peers.map(l => `  watcher down ${l}`), `  cards ${r.cards}`].join('\n'));
  return r;
}

export function registerHomeostasisCommands(loop: Command): void {
  const h = loop.command('homeostasis').description('Loop-agent homeostasis — duties ⊕ SLA · inner watchdog · outer ladder (self-heal → deputy → human) · emergency kit · off-HQ probe');
  h.command('spec <id>').option('--json').action(async (id: string, o: { json?: boolean }) => {
    const { loadAgentHomeostasis } = await import('./spec.js');
    const r = loadAgentHomeostasis(id); print(r, o.json ?? true, ''); if (!r.spec) process.exitCode = 1;
  });
  h.command('gate [id]').description('Contract report: adopted · errors (refuse promotion) · warnings (recipe · diversity · trigger)').option('--json')
    .action(async (id: string | undefined, o: { json?: boolean }) => {
      const { gateRow, gateRows } = await import('./gate.js');
      const rows = id ? [gateRow(id)] : gateRows();
      print(rows, o.json, rows.map(r => [`${r.id}\t${!r.adopted ? 'NOT ADOPTED' : r.ok ? 'ok' : 'ERROR'}`, ...r.errors.map(e => `  ✘ ${e}`), ...r.warnings.map(w => `  ⚠ ${w}`)].join('\n')).join('\n'));
      if (id && !rows[0]!.ok) process.exitCode = 1;
    });
  h.command('inner <id>').description('The inner watchdog sidecar of one agent (long-running · --once = one sample)').option('--once').option('--json').option('--allow-sim', 'allow starting the inner watchdog inside a simulation or test state folder')
    .action(async (id: string, o: { once?: boolean; json?: boolean; allowSim?: boolean }) => {
      const [{ loadAgentHomeostasis }, { innerPorts, isSimOrTestStateRoot, liveStateRoot }, { innerSample, runInner, testRunOver }, { homeoRoot }] = await Promise.all([import('./spec.js'), import('./live.js'), import('./inner.js'), import('./ledger.js')]);
      const { spec, errors } = loadAgentHomeostasis(id);
      if (!spec) throw new Error(`${id}: homeostasis spec refused — ${errors.join(' · ') || 'not adopted'}`);
      const stateRoot = liveStateRoot();
      if (!o.once && isSimOrTestStateRoot(stateRoot) && !o.allowSim) {
        print({ skipped: true, reason: 'sim-or-test-state-root', stateRoot }, o.json, `skipped inner watchdog in simulated/test state folder (${stateRoot})`);
        return;
      }
      const ports = innerPorts(spec, stateRoot);
      if (o.once) { const hb = innerSample(spec, ports); print(hb, o.json ?? true, ''); return; }
      mkdirSync(join(homeoRoot(stateRoot), 'inner'), { recursive: true });
      writeFileSync(join(homeoRoot(stateRoot), 'inner', `${id}.pid`), String(process.pid));
      let draining = false;
      const ac = new AbortController();
      const onStop = () => { draining = true; ac.abort(); };
      process.once('SIGTERM', onStop);
      process.once('SIGINT', onStop);
      try {
        const entryFile = process.argv[1];
        const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
        await runInner(spec, ports, {
          stop: () => draining || testRunOver(process.env, alive),
          signal: ac.signal,
          entryExists: () => !entryFile || existsSync(entryFile),
          onMissingEntry: rounds => console.log(`homeostasis inner ${id}: program file missing ${rounds} rounds in a row (${entryFile}) — exiting`),
        });
      } finally {
        process.removeListener('SIGTERM', onStop);
        process.removeListener('SIGINT', onStop);
      }
    });
  h.command('outer').description('One outer pass as a watcher of the ring (duty SLA · ladder · deputy · inner respawn · peers)').requiredOption('--as <watcher>').option('--json')
    .action(async (o: { as: string; json?: boolean }) => { await runOuter(o.as, !!o.json); });
  h.command('kit <agent> <duty>').description('Run one duty playbook (the emergency kit · deterministic · under the single-writer lease)').requiredOption('--by <who>').option('--degraded').option('--json')
    .action(async (agent: string, duty: string, o: { by: string; degraded?: boolean; json?: boolean }) => {
      const live = await import('./live.js');
      const r = live.runDutyPlaybook(agent, duty, o.by.toUpperCase(), !!o.degraded);
      await live.flushCards();
      print(r, o.json, `${agent}/${duty} by ${o.by} · lease ${r.lease}${r.result ? ` · ${r.result.playbook}${r.result.usedDefault ? ' (kit default)' : ''} · ${r.result.trail.join(' ')}` : ''}`);
    });
  h.command('status [id]').option('--json').action(async (id: string | undefined, o: { json?: boolean }) => {
    const [{ liveStateRoot }, { homeoRoot, readJson }] = await Promise.all([import('./live.js'), import('./ledger.js')]);
    const root = homeoRoot(liveStateRoot());
    const hbDir = join(root, 'heartbeats');
    const ids = id ? [id] : existsSync(hbDir) ? readdirSync(hbDir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)) : [];
    const ladder = readJson<Record<string, { rung: string; since: string }>>(join(root, 'ladder.json')) ?? {};
    // a ring watcher that is a seat (OP) has no loop-agent heartbeat — its liveness is its outer pass beat ⊕ the seat's own mail pulse
    const sp = await import('./spec.js'); const pol = sp.parseKitPolicy(sp.readKitPolicyRaw()).policy; const { seatMailPulse } = await import('./live.js');
    const watcherBeat = (a: string): string | null => {
      const W = a.toUpperCase(); if (!pol || !pol.ring[W]) return null;
      const outer = readJson<{ at: string }>(join(root, 'outer', `${W}.json`))?.at ?? null;
      const seat = pol.watcherSeats[W] ? seatMailPulse(liveStateRoot(), pol.watcherSeats[W]!) : null;
      return `watcher · outer pass ${outer ?? 'never'}${pol.watcherSeats[W] ? ` · seat mail ${seat ?? 'never'}` : ''}`;
    };
    const rows = ids.map(a => ({ agent: a, heartbeat: readJson<import('./ledger.js').Heartbeat>(join(hbDir, `${a}.json`)), watcher: watcherBeat(a), ladder: Object.fromEntries(Object.entries(ladder).filter(([k]) => k.startsWith(`${a}/`))) }));
    print(rows, o.json, rows.map(r => `${r.agent}\t${r.heartbeat ? `${r.heartbeat.status} @${r.heartbeat.at} · ${r.heartbeat.duties.map(d => `${d.id}:${d.state}${d.lagMin !== null ? `(${d.lagMin}m/${d.maxLagMin}m)` : ''}`).join(' ')}` : r.watcher ?? 'no heartbeat'}\n  ladder ${Object.entries(r.ladder).map(([k, v]) => `${k.split('/')[1]}=${v.rung}`).join(' ') || '-'}`).join('\n') || 'no homeostasis heartbeat yet');
  });
  h.command('kpi').description('Self-healing KPI (graphs/policies/homeostasis.yaml kpi:) — findings healed without a human / findings').option('--json').action(async (o: { json?: boolean }) => {
    const [{ liveStateRoot }, sp, { selfHealedRatio }] = await Promise.all([import('./live.js'), import('./spec.js'), import('./ledger.js')]);
    const pol = sp.parseKitPolicy(sp.readKitPolicyRaw()).policy;
    if (!pol?.kpi) { console.error('homeostasis.yaml: no kpi.self_healed_ratio'); process.exitCode = 1; return; }
    const p = join(liveStateRoot(), pol.kpi.ledger);
    const parsed = existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return null; } }) : [];
    const bad = parsed.filter(x => !x).length;
    if (bad) { print({ ratio: null, unreadableRows: bad }, o.json, `${pol.kpi.title}\tunmeasured — ${bad} unreadable row(s) in ${pol.kpi.ledger}`); process.exitCode = 1; return; }
    const r = selfHealedRatio(parsed as Array<Record<string, unknown>>, pol.kpi);
    print(r, o.json, `${pol.kpi.title}\t${r.ratio === null ? 'unmeasured (no finding yet)' : `${(r.ratio * 100).toFixed(0)}%`} (${r.healed}/${r.findings} · escalated ${r.escalated}) · target ${(pol.kpi.target * 100).toFixed(0)}%`);
  });
  h.command('ladder').option('--json').action(async (o: { json?: boolean }) => {
    const [{ liveStateRoot }, { homeoRoot }] = await Promise.all([import('./live.js'), import('./ledger.js')]);
    const p = join(homeoRoot(liveStateRoot()), 'ladder.json');
    const v = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as Record<string, { rung: string; since: string }> : {};
    print(v, o.json, Object.entries(v).map(([k, s]) => `${k}\t${s.rung}\tsince ${s.since}`).join('\n') || 'ladder empty');
  });
  h.command('probe').description('Off-HQ probe — on the remote: judge the pushed HQ pulse and card once (its own scheduler runs this)').option('--json')
    .action(async (o: { json?: boolean }) => {
      const [{ probeJudgeLocal }, live] = await Promise.all([import('./probe-live.js'), import('./live.js')]);
      const r = probeJudgeLocal(live.liveStateRoot()); await live.flushCards(); print(r, o.json, `${r.verdict} · ${r.line}${r.carded ? ' · carded' : ''}`);
    });
}
