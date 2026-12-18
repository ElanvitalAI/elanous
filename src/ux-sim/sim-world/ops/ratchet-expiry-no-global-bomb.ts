import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { adoptionChanges, adoptionTick, expiryAlerts, GRAPH_ADOPTION_POLICY_PATH, loadGraphAdoptionPolicy,
  refViolations, repoFiles, scanScriptRefs } from '../../../kit/ops-work/adoption.js';
import { handCellLookupsFrom } from '../../../kit/mail-route/hand-cells.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RATCHET-EXPIRY-NO-GLOBAL-BOMB',
  title: 'Warn the cell owner 72 hours before KST expiry and gate only related changes',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'ratchet');
    mkdirSync(join(repo, 'graphs/policies'), { recursive: true });
    mkdirSync(join(repo, 'src'));
    const path = join(repo, 'graphs/policies/graph-adoption.yaml');
    const source = join(repo, 'src/a.ts');
    const call = "run(join(tools, 'old.sh'))\n";
    writeFileSync(source, call);
    writeFileSync(join(repo, 'other'), 'base');
    const doc = parse(readFileSync(GRAPH_ADOPTION_POLICY_PATH, 'utf8'));
    doc.references.allow = [{ file: 'src/a.ts', script: 'old.sh', reason: 'migration', cell: 'LAND', expires: '2026-12-14' }];
    writeFileSync(path, stringify(doc));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
    const policy = loadGraphAdoptionPolicy(path);
    const cards: string[] = [];
    const alerts = (at: string) => {
      const now = new Date(at);
      adoptionTick({ entries: [], now, policy, declaredAt: () => null, registered: () => false,
        runs: () => ({ runs: 0, okRuns: 0, lastRunAt: null }), legacy: () => ({ count: 0, sources: [] }),
        ...handCellLookupsFrom(() => [{ id: 'LAND', owner: 'DSP', status: 'yellow' }]),
      }, { stampPath: join(repo, 'stamp'), ledgerPath: join(repo, 'ledger'), openKeys: () => [], resolve: () => {},
        raise: f => { cards.push(f.owner); return 'opened'; } });
      return expiryAlerts(policy, now).map(a => a.detail);
    };
    const before = expiryAlerts(policy, new Date('2026-12-11T14:59:59Z'));
    const start = alerts('2026-12-11T15:00:00Z');
    const two = alerts('2026-12-12T15:00:00Z');
    ctx.recorder.event('C1', { before, start, two, cards });
    if (before.length || start.length !== 1 || !start[0]?.includes('3 days left') || cards.join() !== 'DSP,DSP'
      || two.length !== 1 || two[0] !== 'Ratchet allow row src/a.ts -> old.sh (cell LAND, valid through 2026-12-14 KST, 2 days left). Migrate the caller or renew with a reason.')
      return simWorldFailure('C1/U1: wrong alert window, warning or cell owner');

    const gate = (at = '2026-12-14T15:00:00Z') => {
      const current = loadGraphAdoptionPolicy(path);
      const refs = scanScriptRefs(repoFiles(repo, current), new Set(['old.sh']), current);
      const v = refViolations(refs, current, new Date(at), adoptionChanges(repo, 'HEAD'));
      return Object.values(v).every(rows => !rows.length) ? 'GREEN' : v.stale.length ? 'STALE' : v.expired.length ? 'EXPIRED' : 'OTHER';
    };
    const global = gate();
    writeFileSync(join(repo, 'other'), 'unrelated car');
    const unrelated = gate();
    writeFileSync(source, call + '// changed\n');
    const lastSecond = gate('2026-12-14T14:59:59Z');
    const touched = gate();
    writeFileSync(source, call);
    doc.detect.window_h = 48;
    writeFileSync(path, stringify(doc));
    const otherPolicy = gate();
    doc.references.allow[0].reason = 'changed';
    writeFileSync(path, stringify(doc));
    const row = gate();
    writeFileSync(source, '');
    const stale = gate();
    delete doc.references.allow[0].expires;
    writeFileSync(path, stringify(doc));
    const missing = loadGraphAdoptionPolicy(path).references.malformed;
    ctx.recorder.event('E1-U1', { global, unrelated, lastSecond, touched, otherPolicy, row, stale, missing });
    if (global !== 'GREEN' || unrelated !== 'GREEN' || lastSecond !== 'GREEN' || touched !== 'EXPIRED'
      || otherPolicy !== 'GREEN' || row !== 'EXPIRED' || stale !== 'STALE' || missing.join() !== 'allow[0] missing expires')
      return simWorldFailure('E1/U1: wrong KST boundary, change scope, stale or malformed verdict');
    return { ok: true };
  },
}];
