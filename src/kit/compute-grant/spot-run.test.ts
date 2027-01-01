import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyPullReceiptUpload } from '../gate-desk/pull.js';
import { gitText } from './spot-hq.js';
import { runAssignment, takeHeads, whyNot, type Assignment } from './spot-run.js';

test('PULL-ROAD-JOB-SAYS-WHY: a commit the machine holds already is not in the bundle and is taken from its own source', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-run-'));
  try {
    const at = (name: string) => join(root, name), hq = at('hq'), id = 'a'.repeat(32);
    const git = (repo: string, ...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim();
    };
    git(root, 'init', '-q', hq);
    const commit = (text: string) => { git(hq, 'commit', '-q', '--allow-empty', '-m', text); return git(hq, 'rev-parse', 'HEAD'); };
    const main = commit('main'); git(root, 'clone', '-q', hq, at('held')); const head = commit('head');
    for (const h of [main, head]) git(hq, 'update-ref', `refs/spot/${id}/${h}`, h);
    git(hq, 'bundle', 'create', at('b'), `refs/spot/${id}/${main}`, `refs/spot/${id}/${head}`, `^${main}`);
    expect(git(hq, 'bundle', 'list-heads', at('b'))).not.toContain(main);
    git(root, 'init', '-q', '--bare', at('job')); git(at('job'), 'fetch', '-q', at('held'), 'HEAD');
    takeHeads(at('job'), at('b'), id, [head, main], h => 'refs/elanous/gate/' + h);
    for (const h of [head, main]) expect(gitText(at('job'), ['rev-parse', 'refs/elanous/gate/' + h])).toBe(h);
    expect(() => takeHeads(at('job'), at('b'), id, ['f'.repeat(40)], h => 'refs/elanous/gate/' + h)).toThrow('Spot git failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('PULL-ROAD-JOB-SAYS-WHY: a check that cannot start answers at once with its reason and without an address', async () => {
  const id = 'b'.repeat(32), head = 'c'.repeat(40);
  const step = { schema: 'x', id, jobKey: `pregate-light:1:${head}`, attempt: 1, host: 'spot-one', pr: '1', head };
  const job = { id, kind: 'pregate', host: 'spot-one', head, main: head, steps: [step], bundle_url: 'https://bucket.invalid/source?signature=secret', sha256: 'd'.repeat(64) } as unknown as Assignment;
  const sent: { receipt: { rc: number; stderr: string } }[] = [];
  await runAssignment(job, new AbortController().signal, async body => { sent.push(body as never); }, undefined, async () => new Response(null, { status: 403 }));
  expect(sent.map(s => [s.receipt.rc, s.receipt.stderr])).toEqual([[97, 'Bundle download failed\n__GATE_REMOTE_INFRA=spot-source\n']]);
  expect(verifyPullReceiptUpload(sent[0]!.receipt).ok).toBe(true);
  expect(whyNot(Error('no answer from https://bucket.invalid/source?signature=secret\nat x'))).toBe('no answer from (address) at x');
  // A job HQ took back says nothing.
  const over = new AbortController(); over.abort();
  await expect(runAssignment(job, over.signal, async body => { sent.push(body as never); }, undefined, async () => new Response(null, { status: 403 }))).rejects.toThrow();
  expect(sent).toHaveLength(1);
});
