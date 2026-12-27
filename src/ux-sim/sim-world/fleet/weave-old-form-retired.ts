import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { checkOldGraphForm } from '../../../../scripts/ratchets/old-graph-form.js';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-OLD-FORM-RETIRED', title: 'Old graph form ratchets down',
  async run(ctx) {
    const tests = resolveAlwaysRatchetTests(process.cwd());
    const ratchetTest = 'scripts/ratchets/old-graph-form.test.ts';
    ctx.recorder.event('old-form-shipped-check', { tests });
    if (!tests.includes(ratchetTest)) return simWorldFailure(`expected always-ratchets to include ${ratchetTest}; observed missing`, JSON.stringify(tests));
    const root = join(ctx.universeRoot, 'old-graph-ratchet');
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, 'graphs'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
    const write = (name: string, text: string) => writeFileSync(join(root, 'graphs', name), text);
    git('init', '-q'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'Sim'); git('config', 'commit.gpgsign', 'false');
    write('old.yaml', 'graph_id: old\nentry_node: start\nnodes: []\n');
    write('second.yaml', 'graph_id: second\nentry_node: start\nnodes: []\n');
    git('add', '.'); git('commit', '-qm', 'base');
    write('new.yaml', 'graph_id: new\nentry_node: start\nnodes: []\n');
    const addition = checkOldGraphForm(root, 'HEAD');
    rmSync(join(root, 'graphs', 'second.yaml'));
    const replacement = checkOldGraphForm(root, 'HEAD');
    rmSync(join(root, 'graphs', 'new.yaml'));
    write('old.yaml', 'graph_id: old\nentry_node: fixed\nnodes: []\n');
    const repair = checkOldGraphForm(root, 'HEAD');
    write('old.yaml', 'apiVersion: elanous.dev/graph/v2\ngraph: {id: old}\n');
    const migration = checkOldGraphForm(root, 'HEAD');
    const observed = { addition, replacement, repair, migration };
    ctx.recorder.event('old-form-ratchet', observed);
    if (JSON.stringify(addition) !== '["graphs/new.yaml: new old-form graph"]') return simWorldFailure('new old graph accepted', JSON.stringify(observed));
    if (JSON.stringify(replacement) !== '["graphs/new.yaml: new old-form graph"]' || migration.length !== 0) return simWorldFailure('old graph count ratchet failed', JSON.stringify(observed));
    if (repair.length !== 0) return simWorldFailure('old graph repair refused', JSON.stringify(observed));
    return { ok: true };
  },
}];
