// 12-31: 87 open pull requests over the file cap were written into the fleet's log 351 times in ten minutes, and a mail was tried for each in every sweep. The shipped node
// and its ledger; the list of pull requests and the mail door are made up. One mail and one line for each pull request and head.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodePrBook } from '../../../kit/fleet-conductor/pr-book.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'BIG-PR-IS-SAID-ONCE', title: 'A pull request over the file cap is mailed and written down once for each head', async run(ctx) {
  try {
    const dir = mkdtempSync(join(ctx.universeRoot, 'big-')), policy = loadFleetConductorPolicy(), a = 'a'.repeat(40), b = 'b'.repeat(40);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {} }));
    const pr = (number: number, headRefOid = a, changedFiles = policy.foreignPr.fileCap + 1) => ({ number, state: 'OPEN', title: 'Manual change', headRefName: `x-${number}`, baseRefName: 'main', headRefOid, isCrossRepository: false, isDraft: false, changedFiles, files: [] });
    let list = [pr(1), pr(2), pr(3, a, policy.foreignPr.fileCap)], door = true, mails: string[] = [];
    const ports = { hosts: () => [], proposalSnapshot: () => list, prView: () => null, alertOversize: (n: number, head: string) => { mails.push(`${n}${head[0]}`); return door; } } as unknown as ConductorPorts;
    const lines = (): string[] => existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'oversized-pr').map(e => `${e.pr}${e.sent}`) : [];
    const sweep = async (): Promise<{ mails: string[]; lines: string[] }> => { mails = []; const before = lines().length; await nodePrBook({ dir, policy, runId: 'sim', now: new Date(), ports }); return { mails: mails.sort(), lines: lines().slice(before) }; };
    // A mail that did not go out is tried again: nobody has been told yet.
    door = false; assert.deepEqual((await sweep()).mails, ['1a', '2a']); door = true;
    const first = await sweep(); assert.deepEqual(first.mails, ['1a', '2a'], 'not told yet'); assert.deepEqual(first.lines.filter(l => l.endsWith('true')).sort(), ['1true', '2true']);
    for (let i = 0; i < 3; i++) assert.deepEqual(await sweep(), { mails: [], lines: [] }, 'told already');
    list = [pr(1, b), pr(2)]; assert.deepEqual((await sweep()).mails, ['1b'], 'a new head is news'); assert.deepEqual(await sweep(), { mails: [], lines: [] });
    // One that closed is forgotten, so the ledger does not grow.
    list = [pr(2)]; await sweep(); assert.deepEqual(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).proposalSweep.oversize, { 2: a });
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'a big pull request is said again and again', diff: String((error as Error)?.stack ?? error).slice(0, 1200) }; }
} }];
