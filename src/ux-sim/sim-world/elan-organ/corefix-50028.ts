import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unionMemberStart } from '../../../kit/elan-organ/union-members.js';
import type { LiveElanRequest } from '../../../kit/elan-organ/live.js';
import { loadHeteroBodyContract, writeHandoffManifest } from '../../../kit/hetero-body/contract.js';
import type { BodyFact } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50028', title: 'Execute admission and verifiable repair',
  async run(ctx) {
    const errors: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const root = join(ctx.universeRoot, 'corefix-50028'); mkdirSync(root, { recursive: true });
    const contract = loadHeteroBodyContract();
    const publish = (name: string) => {
      const source = join(root, name); mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'receipt.txt'), name);
      writeFileSync(join(source, 'receipt.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'fixture.receipt', kind: 'doc', title: 'Receipt', path: 'receipt.txt', producedBy: { elan: 'fixture', template: 'fixture', role: 'child-harness' }, version: 1, facts: {} }));
      const result = writeHandoffManifest(contract, { node: name, body: 'child-harness', sourceDir: source, artifactsDir: root, files: ['receipt.txt'] });
      if (!result.ok) throw new Error(JSON.stringify(result));
      return { artifactsDir: root, manifestPath: result.manifestPath, manifestSha256: result.manifestSha256 };
    };
    const plan = publish('plan');
    const request = { organ: 'fixture', lease: 'execute', role: 'execute', template: 'fixture', units: [{ id: 'action', verb: 'execute', goal: 'Synthetic action' }], goal: 'Synthetic execute goal', lane: null, brain: { route: 'fixture', family: 'fixture', channel: 'fixture', model: 'fixture', why: 'sim', skipped: [] } } as unknown as LiveElanRequest;
    for (const mode of ['admission', 'missing', 'corrupt', 'empty', 'ordinary'] as const) {
      const opens: { kind: string; input: any }[] = [];
      const rows: Record<string, unknown>[] = [];
      let clock = 1000;
      const bodies: BodyFact[] = [{ id: mode, host: 'fixture', kind: mode === 'admission' ? 'pod' : 'child-harness', universe: 'test', online: true, ramFreeMb: 60000, ramTotalMb: 64000, cpus: 16 }];
      const first = publish(`${mode}-first`), second = publish(`${mode}-second`);
      let verifications = 0;
      const start = unionMemberStart({
        world: { bodies: () => bodies, account: () => ({ concurrency: null, factor: 1 }), now: () => clock, store: key => key },
        admit: () => ({ universe: 'test', payer: null, shape: 'light', bodies: ['child-harness'] }),
        execute: { plan: async () => plan, verify: async () => { verifications++; return { ok: mode !== 'empty' || verifications > 1, reason: '' }; } },
        async open(req, body) {
          opens.push({ kind: body.kind, input: req.executeHandoff });
          const handoff = mode === 'missing' ? undefined : mode === 'corrupt' ? { ...first, manifestSha256: 'bad' } : opens.length === 1 ? first : second;
          return { elan: 'fixture', done: Promise.resolve({ verdict: 'done', reason: 'done', artifacts: [], handoff }) };
        },
        record(row) { rows.push(row); ctx.recorder.event(String(row.kind), row); if (row.kind === 'union.member.wait') clock = Number.MAX_SAFE_INTEGER; },
      });
      const handle = await start(request);
      const end = 'refused' in handle ? null : await handle.done;
      if (mode === 'admission') {
        check('C1 admission opens', [], opens.map(o => o.kind));
        check('E1 admission queues without opening', { wait: true, opens: [] }, { wait: rows.some(r => r.kind === 'union.member.wait' && typeof r.reason === 'string' && !!r.reason), opens: opens.map(o => o.kind) });
        check('U1 admission real path', { refused: true, opens: [] }, { refused: 'refused' in handle, opens: opens.map(o => o.kind) });
      } else if (mode === 'missing' || mode === 'corrupt') {
        check(`C1 ${mode} opens`, 1, opens.length);
        check(`E1 ${mode} fails without replay`, { verdict: 'failed', opens: 1 }, { verdict: end?.verdict, opens: opens.length });
        check(`U1 ${mode} real path`, { receipt: true, opens: 1 }, { receipt: rows.some(r => r.kind === 'execute.receipt'), opens: opens.length });
      } else if (mode === 'empty') {
        check('C1 empty repair', '', opens[1]?.input?.repair);
        check('E1 empty prior', first, opens[1]?.input?.prior);
        check('U1 empty one repair', { opens: 2, repair: '', prior: first }, { opens: opens.length, repair: opens[1]?.input?.repair, prior: opens[1]?.input?.prior });
      } else {
        check('C1 ordinary succeeds', 'done', end?.verdict);
        check('E1 ordinary one open', 1, opens.length);
        check('U1 ordinary real receipt', true, rows.some(r => r.kind === 'execute.verify' && r.ok === true));
      }
    }
    return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
  },
}];
