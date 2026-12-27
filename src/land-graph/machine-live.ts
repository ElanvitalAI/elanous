import { loadReviewHoldPolicy } from './review-hold.js';
import { planCellNew, loadCellDoorPolicy } from '../kit/cell-door/index.js';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { policy, type BundleDoors } from './machine-bundles.js';
import { addItem, listChecklist } from '../release-loop/checklist.js';
import { butlerTarget } from '../judge-butler/live.js';
import { measureWindows } from './win-receipt-runner.js';
import { measureAdapter } from './machine-adapter-retry.js';

export function machineDoors(input: Parameters<typeof measureWindows>[0]): BundleDoors {
  const { repo, root } = input;
  function gh(...args: string[]) {
    const r = runGhCliWithResult(args, { cwd: repo });
    if (!r.ok || r.maybeTruncated) throw Error(r.stderr.toString() || 'Incomplete bundle PR response');
    return r.stdout.toString().trim();
  }
  return {
    publish(topic, items) {
      const head = policy.branch + topic;
      const marker = loadReviewHoldPolicy().heldTitleMarkers[0];
      if (!marker) throw Error('Missing verification hold marker');
      const title = marker + ' Real-machine bundle (' + topic + ')';
      const body = items.map(i => '- ' + (i.number ? '#' + i.number + ' @ ' : '') + i.head + ' — ' + (i.result ?? 'pending')).join('\n');
      const open = JSON.parse(gh('pr', 'list', '--state', 'open', '--head', head, '--json', 'number,body'));
      if (open.length) {
        if (open[0].body !== body) gh('pr', 'edit', String(open[0].number), '--body', body);
        return;
      }
      const api = 'repos/{owner}/{repo}';
      if (!JSON.parse(gh('api', api + '/git/matching-refs/heads/' + head)).some((r: {ref:string}) => r.ref === 'refs/heads/' + head)) {
        const base = gh('api', api + '/commits/HEAD', '--jq', '.sha');
        gh('api', api + '/git/refs', '-f', 'ref=refs/heads/' + head, '-f', 'sha=' + base);
      }
      const path = api + '/contents/docs/machine-bundles/' + topic + '.md';
      const previous = runGhCliWithResult(['api', path + '?ref=' + head], { cwd: repo });
      if (!previous.ok && !previous.stderr.toString().includes('404')) throw Error(previous.stderr.toString());
      gh('api', '-X', 'PUT', path, '-f', 'branch=' + head, '-f', 'message=' + title,
        '-f', 'content=' + Buffer.from(body).toString('base64'), ...(previous.ok ? ['-f', 'sha=' + JSON.parse(previous.stdout.toString()).sha] : []));
      gh('pr', 'create', '--draft', '--head', head, '--title', title, '--body', body);
    },
    async measure(topic, items) {
      if (policy.topics[topic]?.kind === 'windows') {
        try { lstatSync(join(root, policy.adapter)); }
        catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
          return measureWindows(input, items.filter(i => i.number));
        }
      }
      const failed: typeof items = [];
      const results = measureAdapter(root, repo, topic, items, input.now ?? Date.now, item => failed.push(item));
      if (policy.topics[topic]?.kind === 'windows' && failed.some(i => i.number)) {
        return { ...results, ...await measureWindows(input, failed.filter(i => i.number)) };
      }
      return results;
    },
    followUp(topic, failures) {
      const target = butlerTarget({ hqRoot: repo });
      if (!target.actable) throw Error(target.why);
      const core = failures.some(i => i.result === 'core');
      const id = ('MACHINE-' + topic + '-FU-' + failures.at(-1)!.head.slice(0, 12)).toUpperCase();
      if (listChecklist(target.version).items.some(i => i.id === id)) return;
      const { contract } = planCellNew({ id, claims: ['Reproduce and resolve the machine failure in ' + topic],
        edges: ['A missing host leaves the check pending'], universeEvent: 'Inject the observed failure into the affected entry point' }, loadCellDoorPolicy());
      addItem(target.version, { id, contract: { ...contract, core: contract.core.map(r => ({ ...r, security4: 'unknown' })) }, owner: policy.owner, priority: core ? 'P0' : 'P1', dispatchKind: core ? 'code' : 'measure',
        title: (core ? 'Repair core defect in ' : 'Investigate machine failures in ') + topic,
        body: failures.map(i => i.key + ' ' + i.result + ' ' + i.files.join(' ')).join('\n'), source: 'Real-machine bundle ' + topic,
        doneCriterion: 'Reproduce the failure with a synthetic event and prove the correction in SimKit.',
        origin: { by: 'generator', generator: 'machine-bundles', purpose: 'work' } });
    },
  };
}
