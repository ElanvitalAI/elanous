import type { SimWorldScenario } from '../types.js';

async function child(root: string) {
  const fs = await import('node:fs');
  const { join } = await import('node:path');
  const { mock } = await import('bun:test');
  const realExists = fs.existsSync;
  let hook: ((path: string) => void) | undefined;
  mock.module('node:fs', () => ({ ...fs, existsSync(path: string) {
    const result = realExists(path);
    hook?.(String(path));
    return result;
  } }));
  const route = await import('../../../kit/fleet-harvest-route/index.js');
  const conductor = await import('../../../kit/fleet-conductor/graph-nodes.js');
  const policy = route.parseHarvestRoutePolicy(Bun.YAML.parse(fs.readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
  const paths = route.harvestPaths(root, policy);
  const now = Date.now(), old = 'a'.repeat(40), next = 'b'.repeat(40), at = new Date(now).toISOString();
  const env = (pr: number, head: string) => ({ pr, head, at, cell: null, receipt: null, missing: [] });
  fs.writeFileSync(join(root, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: { 1: { pr: 1, state: 'pass', head: old, cell: null, at } } }));
  let checks = 0, ready = 0, envelopeAttempt = false, envelopePublished = false;
  const lock1 = join(paths.claims, '1.lk');
  hook = path => {
    if (path.startsWith(lock1 + '/') && ++checks === 3) {
      hook = undefined;
      const expired = new Date(now - (policy.mutexStaleSec + 1) * 1000);
      fs.utimesSync(path, expired, expired);
      envelopeAttempt = true;
      envelopePublished = route.writeEnvelope(paths, env(1, next));
    }
  };
  await conductor.nodePass({ dir: root, now: new Date(now), runId: 'race', policy: conductor.loadFleetConductorPolicy(), harvestRoute: { paths, policy }, ports: {
    prView: () => ({ state: 'OPEN', isDraft: true, head: old }),
    prReady: () => { ready++; return true; },
  } as any });
  hook = undefined;
  if (envelopeAttempt && !envelopePublished) envelopePublished = route.writeEnvelope(paths, env(1, next));
  const envelopeHead = route.readEnvelope(paths, 1)?.head;
  const lock2 = join(paths.claims, '2.lk');
  let claimAttempt = false, successor: ReturnType<typeof route.claimHarvest> | undefined;
  hook = path => {
    if (path.startsWith(lock2 + '/')) {
      hook = undefined;
      const expired = new Date(now - (policy.mutexStaleSec + 1) * 1000);
      fs.utimesSync(path, expired, expired);
      claimAttempt = true;
      successor = route.claimHarvest(paths, { pr: 2, head: next, by: 'shell' }, now, policy);
    }
  };
  const original = route.claimHarvest(paths, { pr: 2, head: old, by: 'shell' }, now, policy);
  hook = undefined;
  if (claimAttempt && !successor?.granted) successor = route.claimHarvest(paths, { pr: 2, head: next, by: 'shell' }, now, policy);
  const claimHead = JSON.parse(fs.readFileSync(join(paths.claims, '2.json'), 'utf8')).head;
  let takeoverGranted = false;
  const displaced = route.claimHarvest(paths, { pr: 3, head: old, by: 'shell' }, now, policy, () => {
    const lk = join(paths.claims, '3.lk');
    const expired = new Date(now - (policy.mutexStaleSec + 1) * 1000);
    fs.utimesSync(join(lk, fs.readdirSync(lk)[0]!), expired, expired);
    takeoverGranted = route.claimHarvest(paths, { pr: 3, head: next, by: 'shell' }, now, policy).granted;
  });
  const takeoverHead = JSON.parse(fs.readFileSync(join(paths.claims, '3.json'), 'utf8')).head;
  const { harvestProof } = await import('./GOAL-FLEET-HARVEST-ROUTE-1-REWORK-PROOF.js');
  const prior = await harvestProof(root);
  return { ready, envelopeAttempt, envelopePublished, envelopeHead, claimAttempt, successorGranted: successor?.granted, claimHead, originalGranted: original.granted, takeoverGranted, displacedGranted: displaced.granted, takeoverHead, prior };
}

if (import.meta.main && process.argv[2] === '--child') {
  try { console.log(JSON.stringify(await child(process.argv[3]!))); }
  catch (error) { console.error(error); process.exitCode = 2; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48229', title: 'Harvest publication fences successor heads and claims',
  async run(ctx) {
    const fs = await import('node:fs');
    const { join } = await import('node:path');
    const root = fs.mkdtempSync(join(ctx.universeRoot, 'corefix-48229-'));
    try {
      const p = Bun.spawn([process.execPath, import.meta.path, '--child', root], { stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      if (code !== 0) throw new Error(`C1: expected child exit 0, observed ${code} ${stderr.replace(/\s+/g, ' ')}`);
      const r = JSON.parse(stdout.trim());
      const failures: string[] = [];
      for (const part of ['C1', 'E1', 'U1']) {
        if (r.ready !== 1 || !r.envelopeAttempt || !r.envelopePublished || r.envelopeHead !== 'b'.repeat(40)) failures.push(`${part}: expected nodePass successor head ${'b'.repeat(40)}, observed ${r.envelopeHead} (ready=${r.ready}, attempted=${r.envelopeAttempt}, published=${r.envelopePublished})`);
        if (!r.claimAttempt || !r.successorGranted || r.claimHead !== 'b'.repeat(40)) failures.push(`${part}: expected successor claim head ${'b'.repeat(40)}, observed ${r.claimHead} (attempted=${r.claimAttempt}, granted=${r.successorGranted})`);
      }
      ctx.recorder.event('harvest.fenced-publication', r);
      if (failures.length) throw new Error(failures.join('\u2028'));
      return { ok: true };
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  },
}];
