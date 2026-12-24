import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds } from '../kit/gate-desk/index.js';
import { admitPregateBirth, loadPregateBirthPolicy, submitPregateBirth } from './capsule-pregate.js';

test('birth policy reads the runtime installation and fails on missing or invalid policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'birth-policy-'));
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  try {
    process.env.ELANOUS_RUNTIME_ROOT = root;
    const dir = join(root, 'graphs', 'policies');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'pregate-light.yaml');
    expect(() => loadPregateBirthPolicy()).toThrow();
    writeFileSync(path, 'birth:\n  repository: example/project\n  identity_keep: 17\n');
    expect(loadPregateBirthPolicy()).toEqual({ repository: 'example/project', identityKeep: 17 });
    writeFileSync(path, 'birth:\n  repository: example/project\n  identity_keep: 0\n');
    expect(() => loadPregateBirthPolicy()).toThrow('invalid pregate-light birth policy');
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

const head = 'a'.repeat(40), next = 'b'.repeat(40);
test('only valid ready heads enter the desk; a cut before the identity record is retried', () => {
  const root = mkdtempSync(join(tmpdir(), 'birth-pregate-'));
  try {
    const store = fileDeskStore(root);
    const kinds = parseJobKinds(readFileSync(new URL('../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
    const deps = { store, kinds };
    let calls = 0;
    const enqueue = (pr: number, sha: string) => { calls++; submitPregateBirth(pr, sha, deps); };
    for (const pr of [
      { number: 1, state: 'OPEN', isDraft: true, headRefOid: head },
      { number: 0, state: 'OPEN', isDraft: false, headRefOid: head },
      { number: 1, state: 'UNKNOWN', isDraft: false, headRefOid: head },
      { number: 1, state: 'OPEN', isDraft: false, headRefOid: '' },
    ]) admitPregateBirth(pr, enqueue);
    expect(calls).toBe(0);
    submitPregateBirth(1, head, deps);
    let cut = true;
    const interrupted = { ...store, setCollected(by: string, marks: Record<string, number>) {
      if (cut) { cut = false; throw new Error('simulated interruption'); }
      store.setCollected(by, marks);
    } };
    expect(() => submitPregateBirth(1, next, { store: interrupted, kinds })).toThrow('simulated interruption');
    submitPregateBirth(1, next, deps);
    submitPregateBirth(1, next, deps);
    submitPregateBirth(1, head, deps);
    expect(store.list().map(j => [j.params.head, j.status]).sort()).toEqual([[head, 'cancelled'], [next, 'queued']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two processes submitting the same head leave one queued record', async () => {
  const root = mkdtempSync(join(tmpdir(), 'birth-concurrent-'));
  try {
    const worker = new URL('./capsule-pregate.ts', import.meta.url).href;
    const desk = new URL('../kit/gate-desk/index.ts', import.meta.url).href;
    const kinds = new URL('../../graphs/policies/job-kinds.yaml', import.meta.url).pathname;
    const script = `import { readFileSync } from 'node:fs'; import { submitPregateBirth } from ${JSON.stringify(worker)}; import { fileDeskStore, parseJobKinds } from ${JSON.stringify(desk)}; submitPregateBirth(2, ${JSON.stringify(head)}, { store: fileDeskStore(process.argv[1]), kinds: parseJobKinds(readFileSync(process.argv[2], 'utf8')) });`;
    const children = [0, 1].map(() => Bun.spawn([process.execPath, '-e', script, root, kinds], { stdout: 'pipe', stderr: 'pipe' }));
    const exits = await Promise.all(children.map(child => child.exited));
    expect(exits).toEqual([0, 0]);
    expect(fileDeskStore(root).list().map(j => [j.params.pr, j.params.head, j.status])).toEqual([['2', head, 'queued']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
