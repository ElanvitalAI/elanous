import { loadReviewHoldPolicy } from './review-hold.js';
import { planCellNew, loadCellDoorPolicy } from '../kit/cell-door/index.js';
import { lstatSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { lookedReceipts, needsWords, noteLooked, openBundles, policy, type BundleDoors, type Item } from './machine-bundles.js';
import type { PrInfo } from './land-graph.js';
import { resourceFacts } from '../kit/resource-facts/index.js';
import { winPolicy } from './win-real-machine-policy.js';
import { runnerPolicy } from './win-receipt-runner-policy.js';
import { pickPrTarget } from './win-receipt-runner-target.js';
import { addItem, listChecklist } from '../release-loop/checklist.js';
import { butlerTarget } from '../judge-butler/live.js';
import { measureWindows } from './win-receipt-runner.js';
import { measureAdapter } from './machine-adapter-retry.js';

type Input = Parameters<typeof measureWindows>[0];

function adapterThere(root: string): boolean {
  try { lstatSync(join(root, policy.adapter)); return true; }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; return false; }
}

/** WAITS-FOR-ITS-MACHINE: the Windows checks that can be answered now: a receipt of another road is there, or a machine that fits.
 *  The others stay on the list. They are not started, so they spend no attempt and no letter asks a person for them. */
function answerable(input: Pick<Input, 'root' | 'store' | 'hosts'>, items: readonly Item[], onlyCount = false): Item[] {
  const looked = lookedReceipts(input.root);
  const fits = windowsFit(input);
  return items.filter(i => {
    if (!i.number) return false;
    const pr: PrInfo = { ...i, files: [...i.files], state: 'MERGED', draft: false, base: '', author: '' };
    const size = statSync(join(input.root, winPolicy().receipt_dir, i.number + '.jsonl'), { throwIfNoEntry: false })?.size;
    const before = looked.get(i.key);
    // Kept as the size, or as its negative where the change needs no Windows run at all (waived, no Windows file).
    if (size && before === -size) return false;
    if (!size || before !== size) {
      if (size && onlyCount) return true;
      const seen = input.store.inspect(pr);
      if (seen.startsWith('receipt-')) return true;
      if (size) noteLooked(input.root, i.key, seen === 'missing' ? size : -size);
      if (seen !== 'missing') return false;
    }
    return fits(i);
  });
}

/** Is a Windows machine there that takes this check? */
function windowsFit(input: Pick<Input, 'hosts'>): (item: Item) => boolean {
  let hosts: ReturnType<NonNullable<Input['hosts']>> | undefined;
  return i => !('reason' in pickPrTarget(hosts ??= input.hosts?.() ?? resourceFacts({ fresh: true }).hosts, runnerPolicy(), { ...i, files: [...i.files] }));
}

/** Is there anything a run of the list could do now: bring the published list up to date, read a new receipt, or measure one check?
 *  Asked on a short tick: a new receipt is only counted here, the run compares it. */
export function bundlesCanMove(input: Pick<Input, 'root' | 'store' | 'hosts'>): boolean {
  const { behind, open } = openBundles(input.root);
  if (behind) return true;
  if (!open.length) return false;
  const windows = open.filter(i => policy.topics[i.topic]?.kind === 'windows');
  return windows.length < open.length && adapterThere(input.root) || answerable(input, windows, true).length > 0;
}

/** The text of one bundle: what waits, by the machine it needs, then what was measured. */
export function bundleBody(topic: string, items: readonly Item[]): string {
  const line = (i: Item) => '- ' + (i.number ? '#' + i.number + ' @ ' : '') + i.head + (i.result ? ' — ' + i.result : '');
  const part = (title: string, rows: readonly Item[]) => rows.length ? [title + ' (' + rows.length + ')', ...rows.map(line)].join('\n') : '';
  const waits = needsWords(topic);
  return [part(waits[0]!.toUpperCase() + waits.slice(1), items.filter(i => !i.result)), part('Measured', items.filter(i => i.result))].filter(Boolean).join('\n\n');
}

export function machineDoors(input: Input): BundleDoors {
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
      const body = bundleBody(topic, items);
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
      const isWindows = policy.topics[topic]?.kind === 'windows';
      const windows = async (rows: Item[]) => {
        // A receipt that answers is compared once: its answer goes along to the measuring. «missing» is read again there, under the lock.
        const known = new Map<string, ReturnType<Input['store']['inspect']>>(), inspect: Input['store']['inspect'] = pr => {
          const key = pr.number + '/' + pr.head, seen = known.get(key) ?? input.store.inspect(pr);
          if (seen.startsWith('receipt-')) known.set(key, seen);
          return seen;
        };
        const once: Input = { ...input, store: Object.assign(Object.create(input.store ?? null) as Input['store'], { inspect }) };
        const now = answerable(once, rows);
        return now.length ? measureWindows(once, now) : {};
      };
      if (!adapterThere(root)) return isWindows ? windows(items) : {};
      const failed: typeof items = [];
      // The program may be there for another kind of machine: a Windows check goes to it only where a Windows machine is.
      const fits = windowsFit(input), rows = isWindows ? items.filter(i => fits(i) || (failed.push(i), false)) : items;
      const results = measureAdapter(root, repo, topic, rows, input.now ?? Date.now, item => failed.push(item));
      if (isWindows && failed.some(i => i.number)) {
        return { ...results, ...await windows(failed) };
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
