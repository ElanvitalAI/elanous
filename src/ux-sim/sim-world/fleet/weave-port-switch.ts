// WEAVE-PORT-SWITCH partial prerequisite: never activate a corrupt snapshot.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { simCli } from '../../in-process-cli.js';
import { join } from 'node:path';
import { getActiveGraphVersion, loadGraphPublishPolicy, publishGraphVersion } from '../../../graph-runner/graph-publish.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PORT-SWITCH',
  title: 'Graph snapshot integrity before activation',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'graph.yaml');
    writeFileSync(file, 'id: integrity-test\nversion: "1.0"\n');
    const first = publishGraphVersion({ graphFile: file, root: ctx.universeRoot });
    if (!first.ok) return simWorldFailure('initial publish failed', first.detail);
    writeFileSync(first.active.snapshotPath, 'corrupt\n');
    const retry = publishGraphVersion({ graphFile: file, root: ctx.universeRoot });
    if (retry.ok || retry.error !== 'snapshot_integrity_mismatch') {
      return simWorldFailure('corrupt snapshot activated', 'expected snapshot_integrity_mismatch');
    }
    if (getActiveGraphVersion('integrity-test', ctx.universeRoot)?.activeVersion !== '1.0') {
      return simWorldFailure('active version changed', 'expected 1.0');
    }
    const activeFile = join(ctx.universeRoot, 'graph-publish', loadGraphPublishPolicy().activeFile);
    writeFileSync(activeFile, '[]\n');
    let rejected = false;
    try { getActiveGraphVersion('integrity-test', ctx.universeRoot); } catch { rejected = true; }
    if (!rejected || readFileSync(activeFile, 'utf8') !== '[]\n') {
      return simWorldFailure('corrupt active store accepted', 'expected a read failure without rewriting the store');
    }
    const inventory = join(ctx.universeRoot, 'inventory');
    mkdirSync(inventory, { recursive: true });
    writeFileSync(join(inventory, 'bad.yaml'), 'bad: [');
    const checked = await simCli(['graph', 'weave', inventory, '--all'], {
      allowPaths: [['graph', 'weave']], stateRoot: ctx.universeRoot,
    });
    if (checked.exitCode !== 1) return simWorldFailure('invalid inventory accepted', 'expected exit code 1');
    return { ok: true };
  },
}];
