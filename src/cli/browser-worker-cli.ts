// BROWSER-WORKER-ASIDE-EGO · BROWSER-WORKER-CLOUD-ADAPTER — `elanous work browser …`: the door to the Elanous browser worker.
//   run <url>     spawn a kind=browser worker → open → read → screenshot → result envelope → one run record
//   providers     which browsers this machine offers (probe each, in policy order)
//   friction      the co-evolution feed: friction grouped by browser (what goes back to Aside / ego lite / the cloud provider)
// Records live under <config dir>/browser-workers/. `--inject` (fault scenes) is refused outside an explicit --config-dir
// (test universe only).

import type { Command } from 'commander';
import { registerBrowserCompletionKpi } from '../browser-world/completion-kpi.js';
import { join } from 'node:path';
import { getElanousConfigDir, getElanousConfigDirOverride } from '../elanous-config-dir.js';

async function load() {
  const providers = await import('../nexus/worker-registry/browser-providers.js');
  const policy = providers.parseBrowserWorkerPolicy();
  const ledger = providers.createBrowserLedger(join(getElanousConfigDir(), policy.ledgerDir));
  return { providers, policy, ledger };
}

export function registerBrowserWorkerCommands(workCmd: Command): void {
  const browser = workCmd.command('browser').description('The Elanous browser worker — one browser task through the worker registry (desktop browser · ego lite · Aside · cloud overflow)');

  browser.command('run <url>')
    .description('Open a URL in a browser worker, read it, take a screenshot and print the result envelope (one run record under browser-workers/runs.jsonl)')
    .option('--goal <text>', 'what the worker is asked to do (default: read the page)')
    .option('--provider <id>', 'use this browser only (desktop · ego-lite · aside · cloud requires --overflow)')
    .option('--profile <id>', 'Aside browser profile to drive (required for Aside — the default profile is never driven)')
    .option('--account <id>', 'Aside account selector (e.g. u1)')
    .option('--overflow <reason>', 'send to the cloud browser for this reason (local-unavailable · machine-asleep · parallel-over-local · isolate-risky-site)')
    .option('--inject <faults>', 'test universe only: fail-read[!] · fail-screenshot[!] · fail-record · delay=<ms> · local-unavailable (comma-separated)')
    .option('--json', 'print the run record as JSON')
    .action(async (url: string, opts: { goal?: string; provider?: string; profile?: string; account?: string; overflow?: string; inject?: string; json?: boolean }) => {
      const { providers, policy, ledger } = await load();
      if (opts.inject && !getElanousConfigDirOverride()) {
        console.error('--inject runs only in a test universe (pass --config-dir <dir>).');
        process.exitCode = 2;
        return;
      }
      let injection;
      try { injection = providers.parseBrowserInjection(opts.inject); } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 2;
        return;
      }
      const { WorkerRegistryStore } = await import('../nexus/worker-registry/store.js');
      const { nexusRootDir } = await import('../nexus/paths.js');
      const { mkdirSync } = await import('node:fs');
      mkdirSync(nexusRootDir(), { recursive: true });
      const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'));
      const drivers = providers.buildBrowserDrivers(policy, { profile: opts.profile, account: opts.account });
      const rec = await providers.runBrowserTask({
        store, ledger, policy, drivers, url, goal: opts.goal, provider: opts.provider, overflowReason: opts.overflow, injection,
        command: ['elanous', ...process.argv.slice(2)].join(' '),
        owner: process.env.ELANOUS_TRACK,
      });
      if (opts.json) console.log(JSON.stringify(rec, null, 2));
      else {
        console.log(`${rec.ok ? 'ok' : 'failed'} · ${rec.provider ?? 'no browser'}${rec.overflow ? ` (overflow: ${rec.overflow})` : ''} · ${rec.ms} ms · run ${rec.runId}`);
        if (rec.title || rec.url) console.log(`page: ${rec.title ?? ''} ${rec.url ?? ''}`.trim());
        if (rec.screenshotPath) console.log(`screenshot: ${rec.screenshotPath} (${rec.screenshotBytes} bytes)`);
        if (rec.session) console.log(`session: ${rec.session.isolation} · profile ${rec.session.profile ?? '-'} · owner ${rec.session.ownership ?? '-'} · foreign tabs ${rec.session.foreignTabs ?? '?'}`);
        for (const f of rec.friction) console.log(`friction: ${f.provider} ${f.kind}${f.recovered ? ' (recovered)' : ''} — ${f.detail}`);
        if (rec.card) console.log(`card: ${rec.card.title} — ${rec.card.body}`);
      }
      store.close();
      process.exitCode = rec.ok ? 0 : 1;
    });

  browser.command('actor', { hidden: true }).action(async () => {
    const { runActor } = await import('./browser-fleet-actor-cli.js');
    await runActor();
  });
  browser.command('fleet-watch [cursor]', { hidden: true }).action(async (cursor?: string) => {
    const { watchFleet } = await import('./browser-fleet-actor-cli.js');
    await watchFleet(cursor);
  });
  browser.command('fleet-stop <id>', { hidden: true }).action(async (id: string) => {
    const { stopFleet } = await import('./browser-fleet-actor-cli.js');
    stopFleet(id);
  });

  browser.command('fleet <urls...>')
    .description('Run browser visits in parallel across registered hosts and collect results and screenshots')
    .option('--overflow <reason>', 'allow cloud fallback for this policy reason')
    .option('--json', 'print the fleet result as JSON')
    .action(async (urls: string[], opts: { overflow?: string; json?: boolean }) => {
      const { providers, policy, ledger } = await load();
      const { runBrowserFleet, parseBrowserFleetPolicy } = await import('../nexus/worker-registry/browser-fleet.js');
      const { createRemoteBrowserRunner } = await import('../nexus/worker-registry/browser-fleet-remote.js');
      const { createSshBrowserConnect } = await import('../nexus/worker-registry/browser-fleet-ssh.js');
      const { createBrowserFleetInbox } = await import('../nexus/worker-registry/browser-fleet-inbox.js');
      const { WorkerRegistryStore } = await import('../nexus/worker-registry/store.js');
      const { nexusRootDir } = await import('../nexus/paths.js');
      const { mkdirSync } = await import('node:fs');
      const fleetPolicy = parseBrowserFleetPolicy();
      mkdirSync(nexusRootDir(), { recursive: true });
      const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'));
      const inbox = createBrowserFleetInbox(fleetPolicy.inboxPollMs);
      try {
        const connect = createSshBrowserConnect({
          screenshotDir: join(ledger.dir, 'fleet-shots'),
          timeoutMs: fleetPolicy.actorTimeoutMs,
          maxScreenshotBytes: fleetPolicy.maxScreenshotBytes,
        });
        const result = await runBrowserFleet({
          store, ledger, policy, fleetPolicy, drivers: providers.buildBrowserDrivers(policy),
          remoteRunner: createRemoteBrowserRunner({ store, connect, inbox }),
          visits: urls.map(url => ({ url })), overflowReason: opts.overflow,
        });
        if (opts.json) console.log(JSON.stringify(result, null, 2));
        else {
          for (const visit of result.visits) {
            console.log([visit.ok ? 'ok' : 'failed', visit.url, visit.host ?? visit.overflow, visit.summary, visit.screenshotPath]
              .filter(Boolean).join(' · '));
          }
        }
        process.exitCode = result.ok ? 0 : 1;
      } finally {
        inbox.close();
        store.close();
      }
    });

  browser.command('providers')
    .description('Probe every declared browser in policy order (installed · configured · profile chosen)')
    .option('--profile <id>', 'Aside browser profile to probe with')
    .option('--json', 'JSON output')
    .action(async (opts: { profile?: string; json?: boolean }) => {
      const { providers, policy } = await load();
      const drivers = providers.buildBrowserDrivers(policy, { profile: opts.profile });
      const order = [...policy.localOrder, ...Object.keys(policy.providers).filter((id) => !policy.localOrder.includes(id))];
      const rows = [];
      for (const id of order) {
        const decl = policy.providers[id]!;
        const p = await drivers[id]!.probe();
        rows.push({ id, label: decl.label, runtime: decl.runtime, session: decl.session, ready: p.ok, reason: p.ok ? null : p.reason });
      }
      if (opts.json) { console.log(JSON.stringify(rows)); return; }
      for (const r of rows) console.log(`${r.ready ? 'ready  ' : 'not yet'} ${r.id.padEnd(9)} ${r.runtime.padEnd(6)} ${r.session.padEnd(8)} ${r.label}${r.reason ? ` — ${r.reason}` : ''}`);
    });

  browser.command('friction')
    .description('The co-evolution feed: browser friction (failures · slowness · missing features · overflow · cap) grouped by browser')
    .option('--json', 'JSON output')
    .option('--report', 'Write the English partner report and list checklist drafts')
    .action(async (opts: { json?: boolean; report?: boolean }) => {
      if (opts.report) {
        const { absorbBrowserFriction } = await import('../nexus/worker-registry/friction-absorb.js');
        const report = await absorbBrowserFriction(getElanousConfigDir());
        if (opts.json) { console.log(JSON.stringify(report)); return; }
        console.log(report.summary);
        console.log(`Partner report: ${report.reportPath}`);
        console.log(`Draft checklist: ${report.draftsPath} (${report.drafts.length} drafts)`);
        for (const draft of report.drafts) console.log(`${draft.id} · ${draft.title}`);
        return;
      }
      const { providers, ledger } = await load();
      const summary = providers.summarizeFriction(ledger.readFriction());
      if (opts.json) { console.log(JSON.stringify(summary)); return; }
      if (summary.length === 0) { console.log(`no browser friction recorded (${ledger.dir})`); return; }
      for (const s of summary) console.log(`${s.provider.padEnd(9)} ${s.kind.padEnd(20)} ${String(s.count).padStart(4)}× (${s.recovered} recovered) · last ${s.last} — ${s.lastDetail}`);
    });

  // ELANOUS-BROWSER-EXT-COMPANION — the Elanous extension in the person's own Chrome / Edge / Whale.
  const companion = browser.command('companion').description("The Elanous extension in your own browser — Elanous works in the tabs you share, with your sign-ins");
  companion.command('serve')
    .description('Run the companion hub (loopback) and print the pairing code to type into the Elanous side panel')
    .option('--port <n>', 'listen on this port instead of the policy port (tests)')
    .action(async (opts: { port?: string }) => {
      const { CompanionHub } = await import('../browser-companion/hub.js');
      // A dead code (expired or tried too often) is replaced when the extension next tries; the hub prints the new one.
      const hub = new CompanionHub({ ...(opts.port ? { port: Number(opts.port) } : {}) });
      const { port, code } = hub.start();
      console.log(`Elanous companion hub on 127.0.0.1:${port}`);
      console.log(`Pairing code: ${code}  — open the Elanous side panel in your browser and type it`);
      const quit = () => { hub.stop(); process.exit(0); };
      process.on('SIGINT', quit);
      process.on('SIGTERM', quit);
      await new Promise(() => undefined);
    });
  for (const decision of ['approve', 'deny'] as const) {
    companion.command(`${decision} <request-id>`)
      .description(`${decision === 'approve' ? 'Approve' : 'Decline'} an account pairing request shown in the extension`)
      .action(async (requestId: string) => {
        try {
          const { homedir } = await import('node:os');
          const { decideCompanionAccountPairing } = await import('../browser-companion/discovery.js');
          const result = await decideCompanionAccountPairing(homedir(), requestId, decision);
          if (result === 'paired') console.log('Extension paired using your Elanous account.');
          else if (result === 'denied') console.log('Account pairing declined.');
          else {
            console.error(result === 'expired' ? 'Pairing request expired. Request approval again.' : 'Account pairing unavailable. Check your Elanous member connection.');
            process.exitCode = 1;
          }
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
          process.exitCode = 1;
        }
      });
  }
  const service = companion.command('service').description('Manage the per-user companion hub service');
  for (const action of ['install', 'stop', 'restart'] as const) {
    service.command(action).description(`${action} the companion hub service`).action(async () => {
      try {
        if (getElanousConfigDirOverride()) throw new Error('Service management is unavailable with a custom config directory');
        const executable = Bun.which('eln');
        if (!executable) throw new Error('Installed eln executable not found on PATH');
        const { controlHubService } = await import('../browser-companion/hub-service.js');
        console.log(controlHubService(action, executable, ['work', 'browser', 'companion', 'serve']));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });
  }
  companion.command('status')
    .description('Is the extension paired, which tabs are shared, and the pairing code while none is paired')
    .action(async () => {
      const { callCompanion } = await import('../tool-runtime/companion-browser-runtimes.js');
      const state = await callCompanion('companion_browser_state', {});
      if (state.ok !== true) { console.log(String(state.output ?? state.error)); process.exitCode = 1; return; }
      if (state.paired) { console.log(`paired · ${String(state.browser)} · shared tabs ${Array.isArray(state.shared) ? state.shared.length : 0}`); return; }
      console.log(`hub running on 127.0.0.1:${String(state.port)} · no extension paired`);
      const { companionPairingLine } = await import('../browser-companion/protocol.js');
      const line = companionPairingLine(state.pairing, Date.now());
      if (line) console.log(line);
    });

  // ELANOUS-BROWSER-WORLD-BRIDGE ⊕ STEP-RECEIPTS — «one window = one world» from the terminal: the same verbs the desktop drawer
  // and the extension side panel run, the step receipts every body writes, the step cards any surface answers, and promotion.
  const world = browser.command('world').description('Call Elanous back from a page (memory · HWP · sheet · command · build · Elan) — verbs, step receipts, step cards, promotion to graph nodes');
  registerBrowserCompletionKpi(world);
  const playbook = world.command('playbook').description('Read and learn replay-verified browser playbook facts');
  playbook.command('read <actorId> <url>')
    .description('Read the promoted site playbook as a world fact')
    .action(async (actorId: string, url: string) => {
      const { liveBrowserPlaybooks, playbookSite } = await import('../browser-world/live-playbooks.js');
      const { validBrowserActorKey } = await import('../browser-world/receipts.js');
      const site = playbookSite(url);
      if (!site || !validBrowserActorKey(actorId)) throw new Error('Supply a browser actor ID and an HTTP or HTTPS page URL.');
      const { service, publish } = liveBrowserPlaybooks(getElanousConfigDir());
      console.log(JSON.stringify(service.read({ actorId, site }, publish)));
    });
  playbook.command('complete <actorId> <runId> <url>')
    .description('Report the final completion of a browser actor run')
    .action(async (actorId: string, runId: string, url: string) => {
      const { playbookSite } = await import('../browser-world/live-playbooks.js');
      const { parseWorldPolicy } = await import('../browser-world/policy.js');
      const { browserRunContext, StepLedger } = await import('../browser-world/receipts.js');
      if (!playbookSite(url) || !browserRunContext({ actorId, runId })) {
        throw new Error('Supply a browser actor ID, run ID, and an HTTP or HTTPS page URL.');
      }
      const ledger = new StepLedger(getElanousConfigDir(), parseWorldPolicy());
      ledger.completeRun(runId, actorId, new URL(url).origin);
      const { browserRunResultCard } = await import('../browser-world/run-result-card.js');
      console.log(JSON.stringify({ card: browserRunResultCard(ledger, runId, actorId) }));
    });
  playbook.command('learn <actorId> <runId> <url>')
    .description('Hand off a completed browser run for simulated replay and person review')
    .action(async (actorId: string, runId: string, url: string) => {
      const { learnBrowserPlaybook } = await import('../browser-world/playbook-learn-cli.js');
      if (!(await learnBrowserPlaybook(getElanousConfigDir(), actorId, runId, url))) process.exitCode = 1;
    });
  const worldBridge = async () => {
    const { WorldBridge } = await import('../browser-world/bridge.js');
    const { parseWorldPolicy } = await import('../browser-world/policy.js');
    const { liveWorldPorts } = await import('../browser-world/live-ports.js');
    const { homedir } = await import('node:os');
    const policy = parseWorldPolicy();
    const configDir = getElanousConfigDir();
    return new WorldBridge({ policy, configDir, home: homedir(), surface: 'cli', ports: liveWorldPorts(policy, configDir), log: () => undefined });
  };
  const printOutcome = (out: { status: string; text: string; receipt?: { id: string }; card?: { id: string }; view?: { text: string } }, json?: boolean) => {
    if (json) { console.log(JSON.stringify(out)); return; }
    console.log(`${out.status}${out.receipt ? ` · step ${out.receipt.id}` : ''}${out.card ? ` · card ${out.card.id}` : ''}`);
    console.log(out.text);
    if (out.view && out.view.text !== out.text) console.log(out.view.text);
    if (out.card) console.log(`\nAnswer it here: elanous work browser world decide ${out.card.id} approve|decline`);
  };

  world.command('verbs')
    .description('The world verbs (graphs/policies/browser-world-bridge.yaml) and whether this Elanous offers each')
    .option('--json', 'JSON output')
    .action(async (opts: { json?: boolean }) => {
      const verbs = await (await worldBridge()).verbs();
      if (opts.json) { console.log(JSON.stringify(verbs)); return; }
      for (const v of verbs) console.log(`${v.available ? 'ready  ' : 'not yet'} ${v.id.padEnd(10)} ${v.consent.padEnd(5)} ${v.label} — ${v.help}`);
    });

  world.command('kr-docs-run <url> <attachmentUrl> <page>', { hidden: true })
    .action(async (url: string, attachmentUrl: string, page: string) => {
      const { parseWorldPolicy } = await import('../browser-world/policy.js');
      const { runKrDocs } = await import('../browser-world/kr-docs.js');
      const result = await runKrDocs({ url, title: '', attachmentUrl, page }, parseWorldPolicy(), getElanousConfigDir());
      console.log(JSON.stringify({ krDocs: result }));
    });

  world.command('run <verb>')
    .description('Run one verb on a page context (consent once/each: --yes · card: waits for a decision on any surface)')
    .option('--url <url>', 'the page', '')
    .option('--title <text>', 'the page title', '')
    .option('--selection <text>', 'the selected text')
    .option('--attachment-url <url>', 'the public HWP or HWPX attachment')
    .option('--page <text>', 'the page text')
    .option('--input <text>', 'the request (defaults to the selection)')
    .option('--yes', 'the person agreed to this run')
    .option('--remember', 'with --yes: «Always for this site»')
    .option('--json', 'JSON output')
    .action(async (verb: string, o: { url: string; title: string; attachmentUrl?: string; selection?: string; page?: string; input?: string; yes?: boolean; remember?: boolean; json?: boolean }) => {
      const out = await (await worldBridge()).run({
        verb, ctx: { url: o.url, title: o.title, attachmentUrl: o.attachmentUrl, ...(o.selection ? { selection: o.selection } : {}), ...(o.page ? { page: o.page } : {}), ...(o.input ? { input: o.input } : {}) },
        ...(o.yes ? { confirmed: true } : {}), ...(o.remember ? { remember: true } : {}),
      });
      printOutcome(out, o.json);
      process.exitCode = out.status === 'ok' || out.status === 'waiting' ? 0 : out.status === 'needs-consent' || out.status === 'needs-input' ? 3 : 1;
    });

  world.command('steps')
    .description('Step receipts — what the browser and the world verbs did, newest first (desktop · extension · CLI)')
    .option('--run <id>', 'one run only')
    .option('--limit <n>', 'at most this many', '30')
    .option('--json', 'JSON output')
    .action(async (o: { run?: string; limit: string; json?: boolean }) => {
      const { receiptLine } = await import('../browser-world/receipts.js');
      const steps = (await worldBridge()).ledger.list({ ...(o.run ? { run: o.run } : {}), limit: Number(o.limit) || 30 });
      if (o.json) { console.log(JSON.stringify(steps)); return; }
      if (steps.length === 0) { console.log('no browser steps yet'); return; }
      let run = '';
      for (const s of steps) {
        if (s.run !== run) { run = s.run; console.log(`run ${run}`); }
        console.log(`  ${s.id} ${receiptLine(s)}`);
      }
    });

  world.command('cards')
    .description('Step decision cards (the same text and buttons Telegram and the panels show)')
    .option('--pending', 'only cards waiting for an answer')
    .option('--json', 'JSON output')
    .action(async (o: { pending?: boolean; json?: boolean }) => {
      const { stepCardView } = await import('../browser-world/receipts.js');
      const cards = (await worldBridge()).ledger.cards(o.pending ? { status: 'pending' } : {});
      if (o.json) { console.log(JSON.stringify(cards.map((c) => ({ ...c, view: stepCardView(c) })))); return; }
      if (cards.length === 0) { console.log(o.pending ? 'no step card is waiting' : 'no step cards yet'); return; }
      for (const c of cards) console.log(`${c.id} ${c.status.padEnd(8)} ${c.verb} — ${c.question} (${c.url || 'no page'})`);
    });

  world.command('decide <cardId> <answer>')
    .description('Answer a step card (approve runs the step now, here) — the first answer from any surface wins')
    .option('--json', 'JSON output')
    .action(async (cardId: string, answer: string, o: { json?: boolean }) => {
      if (answer !== 'approve' && answer !== 'decline') { console.error('answer must be approve or decline'); process.exitCode = 2; return; }
      const out = await (await worldBridge()).decide(cardId, answer, 'cli');
      printOutcome(out, o.json);
      process.exitCode = out.status === 'ok' || (answer === 'decline' && out.status === 'refused' && out.text.startsWith('Declined')) ? 0 : 1;
    });

  world.command('promote <stepIds...>')
    .description('Promote steps to graph runner nodes (verify · human · subgraph · autopsy) — one graph YAML, checked by the graph runner')
    .requiredOption('--kind <kind>', 'verify · human · subgraph · autopsy')
    .option('--json', 'JSON output')
    .action(async (stepIds: string[], o: { kind: string; json?: boolean }) => {
      const { PROMOTE_KINDS } = await import('../browser-world/policy.js');
      const { validateGraphYaml } = await import('../browser-world/validate-graph.js');
      if (!(PROMOTE_KINDS as readonly string[]).includes(o.kind)) { console.error(`--kind must be one of ${PROMOTE_KINDS.join(' · ')}`); process.exitCode = 2; return; }
      const out = (await worldBridge()).ledger.promote(stepIds, o.kind as (typeof PROMOTE_KINDS)[number], validateGraphYaml);
      if (o.json) console.log(JSON.stringify(out));
      else console.log(out.ok ? `graph ${out.graphId} → ${out.path}` : `not promoted: ${out.reason}`);
      process.exitCode = out.ok ? 0 : 1;
    });

  world.command('spawn')
    .description('Start `elanous <argv>` in the background and return (the desktop drawer starts Elans this way)')
    .argument('<argv...>', 'the elanous arguments')
    .action(async (argv: string[]) => {
      const { spawnDetached } = await import('../browser-world/live-ports.js');
      const { parseWorldPolicy } = await import('../browser-world/policy.js');
      const policy = parseWorldPolicy();
      const out = spawnDetached(policy.cli.bin, argv, join(getElanousConfigDir(), policy.receipts.dir, 'runs'));
      console.log(out.text);
      process.exitCode = out.ok ? 0 : 1;
    });

  browser.command('aside-parity')
    .description('Show Aside ability parity table against Elanous equivalents and SimKit green scenes')
    .action(async () => {
      const { evaluateAsideAbilityTable, renderAsideAbilityTable } = await import('../browser-world/aside-ability-table.js');
      const rows = evaluateAsideAbilityTable();
      console.log(renderAsideAbilityTable(rows));
    });
}
