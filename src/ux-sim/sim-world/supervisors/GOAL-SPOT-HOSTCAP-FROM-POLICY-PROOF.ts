import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { parseAllDocuments } from 'yaml';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { liveDeskStore, liveRoom } from '../../../kit/gate-desk/live.js';
import { knobOf } from '../../../kit/resource-facts/cap-knobs.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { loadSpotPolicy, nodeLaunch, runSpotNode, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { healing } from '../../../res-graphs/supply-value.js';
import { gateRemoteHostCap, resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import { buildUserConfig } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-13T17:40:00Z');
const shippedConfig = fileURLToPath(new URL('../../../../.elanous-typecheck/config.json', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

// Check structured maps and host/slot rows as well as deployment text. Global
// scalar defaults are not server-specific. Read and parse failures fail closed.
export function shippedHostCapProblems(root = repoRoot): Record<string, unknown>[] {
  const problems: Record<string, unknown>[] = [];
  const slotKey = /(?:slots?|(?:host|server|machine)[_-]?caps?|caps?[_-]?(?:host|server|machine)|^(?:capacity|concurrency|parallelism|max[_-]?(?:jobs|workers))$)/i;
  const hostKey = /^(?:host|server|machine|node|instance)(?:[_-]?(?:name|id))?$/i;
  const maps = /^(?:host[_-]?caps|server[_-]?caps|machine[_-]?caps|(?:host|server|machine)[_-]?slots?|slots?[_-]?(?:by|per)[_-]?(?:host|server|machine))$/i;
  const serverSlotMap = (key: string): boolean => /(?:host|server|machine|instance)/i.test(key) && /(?:slot|concurrency|parallel)/i.test(key);
  const visitValue = (value: unknown, file: string, path: string, inheritedHost?: Record<string, unknown>): void => {
    if (!value || typeof value !== 'object') return;
    const entries = Object.entries(value);
    const selector = entries.find(([key, child]) => hostKey.test(key) && typeof child === 'string' && child.length > 0);
    const count = entries.find(([key, child]) => slotKey.test(key) && (typeof child === 'number' || (typeof child === 'string' && /^\d+$/.test(child))));
    const namedHost = /(?:^|\.)(?:hosts|servers|machines)\.([^.]+)$/i.exec(path);
    const host = selector ? { [selector[0]]: selector[1] } : namedHost && !/^\d+$/.test(namedHost[1]!) ? { host: namedHost[1] } : inheritedHost;
    if (host && count) problems.push({ kind: 'shipped-host-slot-row', file, path, expected: 'no server-specific slot counts', observed: { ...host, [count[0]]: count[1] } });
    const hostLimit = count ?? (namedHost ? entries.find(([key, child]) => /^(?:limit|cap|max)$/i.test(key) && (typeof child === 'number' || (typeof child === 'string' && /^\d+$/.test(child)))) : undefined);
    if (namedHost && hostLimit) {
      problems.push({ kind: 'shipped-named-host-slot', file, path, expected: 'no server-specific slot counts', observed: { [hostLimit[0]]: hostLimit[1] } });
    }
    if (/(?:slots?|caps?)/i.test(path) && /\.(?:hosts|servers|machines)$/i.test(path)) {
      for (const [key, child] of entries) if (typeof child === 'number' || (typeof child === 'string' && /^\d+$/.test(child))) {
        problems.push({ kind: 'shipped-named-host-count', file, path: `${path}.${key}`, expected: 'no server-specific slot counts', observed: child });
      }
    }
    for (const [key, child] of entries) {
      const next = `${path}.${key}`;
      if (child != null && typeof child === 'object' && (maps.test(key) && Object.keys(child).length > 0 || serverSlotMap(key) && Object.entries(child).some(([name, count]) => !/^(?:min|max|default|total|limit|ceiling|floor)$/i.test(name) && (typeof count === 'number' || (typeof count === 'string' && /^\d+$/.test(count)))))) {
        problems.push({ kind: 'shipped-host-cap-map', file, path: next, expected: 'no server-specific slot counts', observed: child });
      }
      visitValue(child, file, next, /^(?:capacity|resources|limits|settings|gateRemote)$/i.test(key) ? host : undefined);
    }
  };
  // The slot path consumes JSON user config and YAML spot, memory, desk and
  // ledger policies. Parse these even if they contain no candidate slot key;
  // an unreadable or malformed input is not evidence of an empty mapping.
  // Other formats, arbitrary aliases and computed deployment rules are outside
  // this inventory's proof; the wider text scan below is only supplementary.
  const slotInputs = [
    '.elanous-typecheck/config.json',
    'graphs/policies/guardian-spot-workers.yaml',
    'graphs/policies/guardian-spot-workers/gateway.yaml',
    'graphs/policies/guardian-spot-workers/phases.yaml',
    'graphs/policies/guardian-spot-workers/fleet.yaml',
    'graphs/policies/land-checks-remote.yaml',
    'graphs/policies/job-kinds.yaml',
    'graphs/policies/host-registry-capacity.yaml',
    'graphs/policies/ops-values.yaml',
  ] as const;
  for (const relative of slotInputs) {
    const file = join(root, relative);
    try {
      const text = readFileSync(file, 'utf8');
      if (relative.endsWith('.json')) visitValue(JSON.parse(text), file, '$');
      else for (const [i, document] of parseAllDocuments(text).entries()) {
        if (document.errors.length) throw document.errors[0];
        const value = document.toJS();
        if (relative === 'graphs/policies/guardian-spot-workers.yaml') {
          const expected = ['guardian-spot-workers/gateway.yaml', 'guardian-spot-workers/phases.yaml', 'guardian-spot-workers/fleet.yaml'];
          const observed = value?.modules;
          if (JSON.stringify(observed) !== JSON.stringify(expected)) problems.push({ kind: 'shipped-slot-module-inventory', file, expected, observed });
        }
        visitValue(value, file, `$[document ${i + 1}]`);
      }
    } catch (error) {
      problems.push({ kind: 'shipped-slot-input', file, expected: 'readable and parseable slot configuration', observed: String(error) });
    }
  }
  const visitDir = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) {
        const nonShipping = /^(?:\.git|node_modules|fixtures?|__tests__|test|tests|out|dist)$/i.test(entry.name)
          || (dir === root && /^(?:docs|evidence|artifacts|graph-runs|loop-logs|\.cache)$/i.test(entry.name))
          // Run output of a checkout (`.elanous-test` holds this very run): git ignores it and nothing ships it. `.elanous-typecheck` is shipped.
          || (dir === root && /^\.elanous(?:-(?!typecheck$).*)?$/i.test(entry.name));
        if (!nonShipping && file !== join(root, 'src/ux-sim/worlds/packs')) visitDir(file);
      } else if (entry.isFile() && !/\.(?:test|spec)\./i.test(entry.name) && (!/^\.env(?:\.|$)/i.test(entry.name) || /^\.env\.example$/i.test(entry.name)) && (/\.(?:json|ya?ml|toml|sh|ps1|bat|cmd|env|tmpl|ini|cfg|conf|properties|xml|tf|hcl|nix)$/i.test(entry.name) || /^(?:Dockerfile(?:[.-].+)?|\.env\.example)$/i.test(entry.name))) {
        const text = readFileSync(file, 'utf8');
        if (/\.(?:json|ya?ml)$/i.test(entry.name)) {
          if (!/^schema:\s*elan-sim-scene@/m.test(text) && /(?:^|[\s,{])["']?(?:[\w-]*slots?[\w-]*|(?:host|server|machine)[_-]?caps?|hosts?|host[_-]?(?:name|id)|servers?|server[_-]?(?:name|id)|machines?|machine[_-]?(?:name|id)|node(?:[_-]?(?:name|id))?|instance(?:[_-]?(?:name|id))?|concurrency|parallelism)["']?\s*:/im.test(text)) {
            try {
              for (const [i, document] of parseAllDocuments(text).entries()) {
                if (document.errors.length) throw document.errors[0];
                visitValue(document.toJS(), file, `$[document ${i + 1}]`);
              }
            } catch (error) { problems.push({ kind: 'shipped-config-parse', file, expected: 'parseable configuration', observed: String(error) }); }
          }
        } else if (/\.toml$/i.test(entry.name)) {
          try { visitValue(Bun.TOML.parse(text), file, '$'); }
          catch (error) { problems.push({ kind: 'shipped-config-parse', file, expected: 'parseable TOML configuration', observed: String(error) }); }
        } else {
          let hostCapSection = false;
          for (const [i, line] of text.split('\n').entries()) {
            const section = line.match(/^\s*\[([^\]]+)\]\s*(?:[#;].*)?$/);
            if (section) hostCapSection = maps.test(section[1]!);
            if (/^\s*(?:#|;|\/\/|<!--)/.test(line)) continue;
            const assignment = /\b(?:(?:host|server|machine)[._-][a-z0-9_.-]+[._-](?:slots?|caps?|concurrency)|(?:slots?|caps?)[._-][a-z0-9_.-]+[._-](?:host|server|machine))\s*[:=]\s*["']?\d+\b/i.test(line);
            const sectionEntry = hostCapSection && /^\s*[\w.-]+\s*[:=]\s*["']?\d+\b/.test(line);
            const xmlRow = /<(?:host|server|machine)\b(?=[^>]*\b(?:name|id)\s*=\s*["'][^"']+["'])(?=[^>]*\b(?:slots?|caps?|concurrency)\s*=\s*["']\d+["'])/i.test(line);
            if (assignment || sectionEntry || xmlRow) {
              problems.push({ kind: 'shipped-host-slot-deployment', file, line: i + 1, expected: 'no server-specific slot counts', observed: line });
            }
          }
        }
      }
    }
  };
  visitDir(root);
  return problems;
}

function onboardSpot(universeRoot: string, ledgerPath: string, host: string, offerId: string, cpus: number, ramGiB: number, fixed = false, slotsPerWorker?: number) {
  const now = new Date(T0);
  const basePolicy = loadSpotPolicy();
  const policy = slotsPerWorker === undefined ? basePolicy : { ...basePolicy, demand: { ...basePolicy.demand, slotsPerWorker } };
  const offer = policy.offers.find(o => o.id === offerId) ?? policy.offers[0]!;
  const root = join(universeRoot, 'seat', 'RES', 'graph-state');
  const seat = join(universeRoot, 'seat');
  mkdirSync(join(root, 'vm-autoscale'), { recursive: true });
  writeFileSync(join(root, 'vm-autoscale/candidates.json'), JSON.stringify({
    ts: now.toISOString(), candidates: [], pressure: { on: true, sustained: true, why: 'pregate queued 190 · host-room' },
  }));
  if (fixed) healing(root, 'recovering', 'capability-restore', new Date(T0 + 7_200_000));
  const deps: SpotDeps = {
    now, root, seatState: seat, worldLedgerPath: ledgerPath, fixed,
    ...(fixed ? {
      bridge: { host: 'recovering', role: 'gate', eta: new Date(T0 + 7_200_000).toISOString(), expiry: new Date(T0 + 7_200_000 + 900_000).toISOString() },
      machineScale: {
        stateRoot: root,
        world: () => ({
          hosts: [{
            host: 'recovering', roles: ['gate'], paid: false, paidApproved: false, hq: false,
            health: 'unhealthy', priority: 1, ncpu: null, note: null, source: 'ledger',
            readiness: { verdict: 'not-ready', failed: ['base'], at: now.toISOString() },
          }],
        }),
      },
    } : {}),
    policy: { ...policy, offers: [offer], fleet: { ...policy.fleet, minWorkers: 0 }, phases: { ...policy.phases, hq_on_cloud: { ...policy.phases.hq_on_cloud, minWorkers: 0 } } },
    runRateUsd: () => 0,
    ratesTsv: () => 'vm\tr8g.2xlarge\tap-northeast-2\tlinux\t0.56848\n',
    rosterSampleMin: () => 10,
    leases: () => [],
    jev: async (state) => ({ ok: true, probabilities: { [(state as { rule: { choice: string } }).rule.choice]: 0.9, keep: 0.1 }, threshold: 0.7, model: 'sim' }),
    incident: { raise: () => 'raised' },
    meter: () => {},
    facts: { register: () => {}, retire: () => {} },
    onboardSafety: { sourceTree: () => ({ id: 'source_tree_fresh', ok: true, remediated: false, detail: 'ok' }) },
    hqRepo: () => '/fixture/repo',
    gateMirror: () => '~/mirror',
    newHost: () => host,
    async spotAsync(step, h, o) { return this.spot(step, h, o); },
    spot: (step, h) => {
      const ok = (v: unknown) => ({ status: 0, stdout: `${JSON.stringify(v)}\n`, stderr: '' });
      switch (step) {
        case 'quota': return ok({ pool: 'sim', available: 100, units: 8 });
        case 'score': return ok({ score: 8 });
        case 'price': return ok({ usd: 0.2 });
        case 'launch': return ok({ instanceId: `i-${h}`, publicIp: '203.0.113.9', zone: 'z', type: offer.type, market: offer.market });
        case 'join': return ok({ tailnetIp: '100.64.0.9' });
        case 'source': return ok({ main: '0123456789abcdef0123456789abcdef01234567' });
        case 'version': return ok({ eln: '0.4.14-dev.0 261213_1740 7f9a255a9d0000000000000000000000000000ff' });
        case 'auth': return ok({ repo: 'ok' });
        case 'smoke': return ok({ task: 'SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=2 rc=0' });
        default: return { status: 2, stdout: '', stderr: `unknown ${step}` };
      }
    },
    res: (step) => {
      if (step === 'detect') return { status: 0, stdout: `${JSON.stringify({ os: 'linux-ubuntu', cpus, ramGiB, ramBytes: ramGiB * 1024 ** 3, container: 'docker', wsl: false })}\n`, stderr: '' };
      if (step === 'sanitize') return { status: 0, stdout: 'ok\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
  };
  return { deps, offer };
}

// Changes: tests only — strengthen the spot host-cap simulation with independent slot limits
// and checks of shipped policies; no product behavior changes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF',
  title: 'Onboarded spots write policy slots to the world ledger; gate-remote and desk read them without config literals',
  async run(ctx) {
    const ledgerDir = mkdtempSync('/tmp/spot-hostcap-');
    try {
    const ledgerPath = join(ledgerDir, 'resource-ledger.jsonl');
    const policy = loadSpotPolicy();
    const spots = [
      { host: `spot-30g-${ctx.seed}`, offerId: 'aws-apne2-r8g-2xlarge', cpus: 8, ramGiB: 30, expectCap: 3 },
      { host: `spot-61g-${ctx.seed}`, offerId: 'aws-apne2-r8g-2xlarge', cpus: 8, ramGiB: 61, expectCap: 3 },
      { host: `spot-16g-${ctx.seed}`, offerId: 'aws-spot-c8g-2xl-a', cpus: 8, ramGiB: 16, expectCap: 2 },
    ] as const;
    // 12-13 ready rows, as preserved in capacity-rubric.sim.test.ts: reconstruct
    // detection responses from the recorded 8-core / RAM observations, not the
    // original launch events, which are not in that fixture.
    const replay = [
      { host: 'spot-aws-12131519-f21bcbbd', offerId: 'aws-spot-c8g-2xl-a', cpus: 8, ramGiB: 15, expectCap: 1 },
      { host: 'spot-aws-12131203-29be6971', offerId: 'aws-apne2-r8g-2xlarge', cpus: 8, ramGiB: 30, expectCap: 3 },
      { host: 'spot-aws-12131630-72e8fdc0', offerId: 'aws-apne2-r8g-2xlarge', cpus: 8, ramGiB: 61, expectCap: 3 },
    ] as const;

    for (const s of [...spots, ...replay]) {
      const { deps } = onboardSpot(ctx.universeRoot, ledgerPath, s.host, s.offerId, s.cpus, s.ramGiB);
      const factsOut = await runSpotNode('facts', deps);
      if (factsOut.outcome !== 'ok') return simWorldFailure(`facts failed for ${s.host} expected ok; observed ${JSON.stringify(factsOut)}`);
      const launched = await runSpotNode('launch', deps);
      if (launched.outcome !== 'ok') return simWorldFailure(`launch failed for ${s.host} expected ok; observed ${JSON.stringify(launched)}`);
      const joined = await runSpotNode('join', deps);
      if (joined.outcome !== 'ok') return simWorldFailure(`join failed for ${s.host} expected ok; observed ${JSON.stringify(joined)}`);
      const onboarded = await runSpotNode('onboard', deps);
      if (onboarded.outcome !== 'ok') return simWorldFailure(`onboard failed for ${s.host} expected ok; observed ${JSON.stringify(onboarded)}`);
    }

    // A wider host can hold three checks under the current desk CPU and memory policy.
    const wideSpot = { host: `spot-61g-16c-${ctx.seed}`, offerId: 'aws-apne2-r8g-2xlarge', cpus: 16, ramGiB: 61, expectCap: 3 } as const;
    {
      const { deps } = onboardSpot(ctx.universeRoot, ledgerPath, wideSpot.host, wideSpot.offerId, wideSpot.cpus, wideSpot.ramGiB);
      for (const step of ['facts', 'launch', 'join', 'onboard'] as const) {
        const result = await runSpotNode(step, deps);
        if (result.outcome !== 'ok') return simWorldFailure(`${step} failed for ${wideSpot.host}: expected ok, observed ${JSON.stringify(result)}`);
      }
    }

    // Change the policy at the real onboarding door, not just the slot helper.
    for (const [ram, expected] of [[61, 4], [16, 2]] as const) {
      const host = `spot-alternate-policy-${ram}-${ctx.seed}`;
      const { deps, offer } = onboardSpot(ctx.universeRoot, ledgerPath, host, 'aws-apne2-r8g-2xlarge', 8, ram, false, 4);
      for (const step of ['facts', 'launch', 'join', 'onboard'] as const) {
        const result = step === 'launch' ? await nodeLaunch(deps, offer) : await runSpotNode(step, deps);
        if (result.outcome !== 'ok') return simWorldFailure(`${step} failed for ${host}: ${JSON.stringify(result)}`);
      }
      const fact = resourceFacts({ ledgerPath, now: new Date(T0), fresh: true }).hosts.find(f => f.host === host);
      const actual = knobOf(fact, 'slots');
      if (actual !== expected) return simWorldFailure(`alternate policy RAM ${ram}: expected ${expected} slots, observed ${actual}`);
    }

    const fixedHost = `fixed-od-64g-${ctx.seed}`;
    const fixedSeed = writeHost({
      host: fixedHost, op: 'add', kind: 'vm', by: 'GUARDIAN', health: 'ready',
      capacity: { slots: 6 }, reason: 'approved fixed on-demand VM capacity',
    }, { ledgerPath, now: new Date(T0) });
    if (fixedSeed.result !== 'applied') return simWorldFailure(`seed failed for ${fixedHost} expected applied; observed ${JSON.stringify(fixedSeed)}`);
    {
      const { deps, offer } = onboardSpot(ctx.universeRoot, ledgerPath, fixedHost, 'aws-od-r8g-2xl-b', 8, 64, true);
      const factsOut = await runSpotNode('facts', deps);
      if (factsOut.outcome !== 'ok') return simWorldFailure(`facts failed for ${fixedHost} expected ok; observed ${JSON.stringify(factsOut)}`);
      const launched = await nodeLaunch(deps, offer);
      if (launched.outcome !== 'ok') return simWorldFailure(`launch failed for ${fixedHost} expected ok; observed ${JSON.stringify(launched)}`);
      const joined = await runSpotNode('join', deps);
      if (joined.outcome !== 'ok') return simWorldFailure(`join failed for ${fixedHost} expected ok; observed ${JSON.stringify(joined)}`);
      const onboarded = await runSpotNode('onboard', deps);
      if (onboarded.outcome !== 'ok') return simWorldFailure(`onboard failed for ${fixedHost} expected ok; observed ${JSON.stringify(onboarded)}`);
    }

    const facts = resourceFacts({ ledgerPath, now: new Date(T0), fresh: true }).hosts;
    const lookup = (host: string) => facts.find(f => f.host === host);
    // Read the tracked sparse config, not an invented empty config: hostCaps keys are
    // server names and values are slot counts. A shipped override defeats C1.
    const config = JSON.parse(readFileSync(shippedConfig, 'utf8'));
    const loadedConfig = buildUserConfig(shippedConfig);
    const defaultSettings = resolveGateRemoteSettings(loadedConfig.gateRemote, {} as NodeJS.ProcessEnv);

    const problems: Record<string, unknown>[] = [];
    try { problems.push(...shippedHostCapProblems()); }
    catch (error) { problems.push({ kind: 'shipped-config-read', expected: 'files readable and host-cap candidates parseable', observed: String(error) }); }
    // Inspect the shipped policy as data, not just the fields retained by its parser.
    const policyFile = fileURLToPath(new URL('../../../../graphs/policies/guardian-spot-workers.yaml', import.meta.url));
    const inspectHostCaps = (value: unknown, path: string): void => {
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        const childPath = `${path}.${key}`;
        if (/^host_?caps$/i.test(key) && child && typeof child === 'object' && Object.keys(child).length > 0) {
          problems.push({ kind: 'policy-hostCaps', path: childPath, expected: 'no server-specific slot counts', observed: child });
        }
        inspectHostCaps(child, childPath);
      }
    };
    const rawPolicy = parseYaml(readFileSync(policyFile, 'utf8'));
    inspectHostCaps(rawPolicy, 'guardian-spot-workers.yaml');
    // The shipped loader joins these module paths relative to the policy directory.
    for (const module of rawPolicy.modules ?? []) {
      if (typeof module !== 'string' || !/^(?:[\w-]+\/)*[\w-]+\.yaml$/.test(module)) {
        problems.push({ kind: 'policy-module', expected: 'relative YAML module path', observed: module });
        continue;
      }
      const moduleFile = fileURLToPath(new URL(`../../../../graphs/policies/${module}`, import.meta.url));
      inspectHostCaps(parseYaml(readFileSync(moduleFile, 'utf8')), module);
    }
    const landPolicy = fileURLToPath(new URL('../../../../graphs/policies/land-checks-remote.yaml', import.meta.url));
    inspectHostCaps(parseYaml(readFileSync(landPolicy, 'utf8')), 'land-checks-remote.yaml');
    inspectHostCaps(config, '.elanous-typecheck/config.json');
    if (policy.demand.slotsPerWorker !== 3) {
      problems.push({ kind: 'policy-slots', expected: 3, observed: policy.demand.slotsPerWorker });
      problems.push({ kind: 'policy-slots-per-worker', expected: 3, observed: policy.demand.slotsPerWorker });
    }
    if (Object.keys(defaultSettings.hostCaps ?? {}).length > 0) {
      problems.push({ kind: 'loaded-config-hostCaps', expected: 'no server-specific slot counts', observed: defaultSettings.hostCaps });
    }
    if (config.gateRemote?.hostCaps != null && Object.keys(config.gateRemote.hostCaps).length > 0) {
      problems.push({ kind: 'shipped-config-hostCaps', expected: 'no server-specific slot counts', observed: config.gateRemote.hostCaps });
    }
    const smallOffer = policy.offers.find(o => o.id === spots[2].offerId);
    if (!smallOffer || smallOffer.ncpu !== 8 || smallOffer.memGb !== 16) {
      problems.push({ kind: 'small-offer', expected: { ncpu: 8, memGb: 16 }, observed: smallOffer ?? null });
    }
    for (const s of spots) {
      const fact = lookup(s.host);
      const ledgerSlots = knobOf(fact, 'slots');
      const gateCap = gateRemoteHostCap(defaultSettings, s.host, lookup);
      if (ledgerSlots !== s.expectCap || gateCap !== s.expectCap) {
        problems.push({ host: s.host, ramGiB: s.ramGiB, ledgerSlots, gateCap, expectCap: s.expectCap });
      }
    }
    // Independent historical-row expectations: removing any replay row must fail.
    for (const [host, expected] of [
      ['spot-aws-12131519-f21bcbbd', 1],
      ['spot-aws-12131203-29be6971', 3],
      ['spot-aws-12131630-72e8fdc0', 3],
    ] as const) {
      const observed = knobOf(lookup(host), 'slots');
      if (observed !== expected) problems.push({ kind: '12-13-replay-slots', host, expected, observed: observed ?? null });
    }
    const fixedFact = lookup(fixedHost);
    const fixedSlots = knobOf(fixedFact, 'slots');
    const fixedGateCap = gateRemoteHostCap(defaultSettings, fixedHost, lookup);
    if (fixedSlots !== 6 || fixedGateCap !== 6) {
      problems.push({ kind: 'fixed-vm-preserved', host: fixedHost, ledgerSlots: fixedSlots, gateCap: fixedGateCap, expectCap: 6 });
    }

    // C2: config hostCap is not clamped to 2, and config hostCaps stays an explicit override.
    const raisedDefault = resolveGateRemoteSettings({ hostCap: 3 }, {} as NodeJS.ProcessEnv);
    if (raisedDefault.hostCap !== 3) problems.push({ kind: 'hostCap-clamp', actual: raisedDefault.hostCap, expect: 3 });
    const overrideSettings = resolveGateRemoteSettings({ hostCaps: { [spots[0].host]: 5 } }, {} as NodeJS.ProcessEnv);
    const overrideCap = gateRemoteHostCap(overrideSettings, spots[0].host, lookup);
    if (overrideCap !== 5) problems.push({ kind: 'hostCaps-override', actual: overrideCap, expect: 5 });

    // U1: since #53844 the 61 GB ledger cap of 3 is a ceiling; memory holds two checks of 21 GB.
    const store = liveDeskStore(ctx.universeRoot);
    const s61Fact = lookup(spots[1].host);
    const deskFacts = s61Fact ? [{ ...s61Fact, ncpu: 8, spotProfile: { tailnetIp: null, ramGiB: 61 }, preemptible: true, roles: ['gate'] as const, health: 'healthy' as const, loadAt: new Date(T0).toISOString(), guardian: { ...s61Fact.guardian, capacity: { ...(s61Fact.guardian?.capacity as Record<string, unknown> | undefined), cores: 8, memGb: 61 } } }] : [];
    const [room61] = liveRoom('cheap-check', T0, ctx.universeRoot, store, {}, {
      laneHosts: [{ host: spots[1].host, ncpu: 8, load1: 0.2, capacity: null, active: 0, ok: true, why: '' }],
      facts: deskFacts,
      settings: defaultSettings,
    });
    if ((room61?.slotCap ?? 0) !== 2) {
      problems.push({ kind: 'desk-room-61g', actual: room61?.slotCap ?? null, expect: 2 });
    }

    // Replay each recorded ready row through the desk, retaining its observed CPU,
    // RAM and load. The desk's current memory/CPU budget can be below ledger slots.
    for (const s of [...replay, wideSpot]) {
      const fact = lookup(s.host);
      const facts = fact ? [{ ...fact, ncpu: s.cpus, spotProfile: { tailnetIp: null, ramGiB: s.ramGiB }, preemptible: true, roles: ['gate'] as const, health: 'healthy' as const, loadAt: new Date(T0).toISOString(), guardian: { ...fact.guardian, capacity: { ...(fact.guardian?.capacity as Record<string, unknown> | undefined), cores: s.cpus, memGb: s.ramGiB } } }] : [];
      const [room] = liveRoom('cheap-check', T0, ctx.universeRoot, store, {}, {
        laneHosts: [{ host: s.host, ncpu: s.cpus, load1: 0.2, capacity: null, active: 0, ok: true, why: '' }],
        facts,
        settings: defaultSettings,
      });
      const expected = s.host === wideSpot.host ? 3 : s.ramGiB === 15 ? 0 : s.ramGiB === 30 ? 1 : 2;
      // passRoom omits a host with no room; do not treat a missing positive-cap row as zero.
      const observed = room?.slotCap ?? (expected === 0 ? 0 : null);
      if (observed !== expected) problems.push({ kind: 'desk-replay-slot-cap', host: s.host, expected, observed });
    }

    ctx.recorder.event('spot-hostcap-proof', { problems });
    return problems.length ? simWorldFailure(`spot hostcap policy proof: expected vs observed ${JSON.stringify(problems)}`) : { ok: true };
    } finally { rmSync(ledgerDir, { recursive: true, force: true }); }
  },
}];
