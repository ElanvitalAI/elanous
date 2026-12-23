import { Command } from 'commander';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-BOOKMARK-HISTORY-MEMORY-PROOF',
  title: 'Successful labelled browser visits survive CLI restart and recall by task on one device.',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'browser-recall');
    // Synthetic world facts; no live browser, network, account or credentials.
    const facts = { site: 'https://reference.invalid', task: '분기 보고서', host: 'synthetic-browser' };
    let failVisit = false, site = facts.site;
    const remote = async () => failVisit ? { ok: false, code: 'navigation-failed' }
      : { ok: true, url: `${site}/private?token=canary#fragment`, title: 'Private title' };
    async function cli(args: string[], historyRoot = root) {
      const lines: string[] = [];
      let code = 0;
      const program = new Command().exitOverride();
      registerBrowserAnnotateCommand(program, { historyRoot, remote, out: { log: s => lines.push(s) }, exit: n => { code = n; } });
      await program.parseAsync(['browser', ...args], { from: 'user' });
      return { code, text: lines.join('\n') };
    }
    const visit = (task?: string) => cli(['open', '--host', facts.host, '--args', JSON.stringify({ url: site }),
      '--json', ...(task === undefined ? [] : ['--task', task])]);
    await visit();
    let result = await cli(['recall', facts.task, '--json']);
    if (JSON.parse(result.text).visits.length !== 0) return { ok: false, diff: 'Unlabelled visit retained' };
    await visit(facts.task);
    await visit(facts.task); // Repeat visits update, rather than duplicate, the task/site association.
    // A second kind of work keeps its own site: neither recall shows the other's.
    site = 'https://tickets.invalid';
    await visit('여행 예약');
    site = facts.site;
    const travel = JSON.parse((await cli(['recall', '여행 예약', '--json'])).text).visits;
    if (travel.length !== 1 || travel[0].site !== 'https://tickets.invalid') return { ok: false, diff: 'The second kind of work lost its own site' };
    result = await cli(['recall', '보고서', '--json']);
    const rows = JSON.parse(result.text).visits;
    if (result.code || rows.length !== 1 || rows[0].site !== facts.site || rows[0].task !== facts.task
      || !Number.isFinite(Date.parse(rows[0].visitedAt)) || result.text.includes('canary'))
      return { ok: false, diff: 'Expected one persisted, sanitized task/site match' };
    failVisit = true;
    await visit('failed task');
    const rejected = JSON.parse((await cli(['recall', 'failed task', '--json'])).text).visits;
    const other = JSON.parse((await cli(['recall', facts.task, '--json'], join(root, 'other-device'))).text).visits;
    const literal = JSON.parse((await cli(['recall', '%', '--json'])).text).visits;
    const empty = await cli(['recall', ' ', '--json']);
    if (rejected.length || other.length || literal.length || empty.code !== 1)
      return { ok: false, diff: 'Failed visit, device isolation or literal query boundary failed' };
    writeFileSync(join(root, 'browser-memory', 'visits.sqlite'), 'corrupt database');
    const corrupt = await cli(['recall', facts.task, '--json']);
    if (corrupt.code !== 1 || JSON.parse(corrupt.text).ok !== false)
      return { ok: false, diff: 'Unreadable history must fail, not report no matches' };
    ctx.recorder.event('browser.task-recall', { matches: rows.length, local: true, failedVisits: rejected.length });
    return { ok: true };
  },
}];
