import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acpApprovalGatedDispatch } from '../acp/core-turn-bridge.js';
import { closedPlace, closedPlaceAvailable, closedPlaceProfile, closedPlaceRefusal, passedOver, passedOverNote } from './closed-place.js';

const GIT = "error: failed to stat 'src/credentials.json': Operation not permitted\nerror: failed to stat 'src/.env': Operation not permitted\nerror: failed to stat 'src/.env': Operation not permitted";
const RG = 'rg: ./id_rsa: Operation not permitted (os error 1)';

it('a search that found something names what it passed over, once each', () => {
  expect(passedOver('git grep -n needle', { stdout: 'a.ts:1:needle', stderr: GIT })).toEqual(['credentials.json', '.env']);
  expect(passedOver('rg needle . | head -3', { stdout: './a.ts:needle', stderr: RG })).toEqual(['id_rsa']);
  expect(passedOverNote(['.env'])).toContain('not searched');
});

it('is asked about as before when it names such a place, found nothing, or was refused anything else', () => {
  expect(passedOver('rg needle ~/.ssh/id_rsa', { stdout: 'x', stderr: RG })).toBeNull();
  expect(passedOver('git grep needle -- src/.env', { stdout: 'x', stderr: GIT })).toBeNull();
  expect(passedOver('git grep needle', { stdout: '', stderr: GIT })).toBeNull();
  expect(passedOver('rg needle', { stdout: 'x', stderr: `${RG}\nrg: ./plain.txt: Operation not permitted (os error 1)` })).toBeNull();
  expect(passedOver('rg -l needle | xargs cat', { stdout: 'x', stderr: `${RG}\ncat: id_rsa: Operation not permitted` })).toBeNull();
  expect(passedOver('cat a id_rsa', { stdout: 'x', stderr: 'cat: id_rsa: Operation not permitted' })).toBeNull();
  expect(passedOver('rg needle', { stdout: 'x', stderr: '' })).toBeNull();
  expect(closedPlaceRefusal('git grep needle', { exitCode: 1, stdout: '', stderr: GIT })?.keys).toBe(true);
});

it.if(closedPlaceAvailable())('in the real closed place the file named like a key stays unread', () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'passed-'))), own = realpathSync(mkdtempSync(join(tmpdir(), 'passed-own-')));
  try {
    for (const file of ['a.txt', '.env', 'id_rsa']) writeFileSync(join(folder, file), 'needle\n');
    spawnSync('git', ['-C', folder, 'init', '-q']); spawnSync('git', ['-C', folder, 'add', '-A', '-f']);
    const ran = spawnSync('/usr/bin/sandbox-exec', ['-p', closedPlaceProfile(own), '/bin/zsh', '-c', 'git grep -n needle'], { cwd: folder, encoding: 'utf8' });
    expect(ran.stdout.trim()).toBe('a.txt:1:needle');
    expect(passedOver('git grep -n needle', ran)?.sort()).toEqual(['.env', 'id_rsa']);
  } finally { for (const one of [folder, own]) rmSync(one, { recursive: true, force: true }); }
});

it.if(closedPlaceAvailable())('through the chat: the search is answered without a question, with the names; the one that found nothing asks', async () => {
  const asked: string[] = [];
  let answer: Record<string, unknown> = {};
  const turn = { sessionId: 'passed', userText: 'x', audience: 'operator', webClient: true, promptBlocks: [], isAborted: () => false,
    approveTool: async (ask: { plain?: { ko: string } }) => { asked.push(ask.plain?.ko ?? ''); return { allowed: false, reason: 'rejected' }; } } as any;
  const run = (command: string) => acpApprovalGatedDispatch(turn, async () => { const place = closedPlace.getStore(); if (place) place.used = true; return answer; }, new AbortController().signal)('Bash', { command }, {} as any) as Promise<any>;
  answer = { exitCode: 0, stdout: 'a.ts:1:needle', stderr: GIT };
  for (let i = 0; i < 2; i++) expect((await run('git grep -n needle')).note).toContain('credentials.json, .env');
  expect(asked).toEqual([]);
  answer = { exitCode: 1, stdout: '', stderr: GIT };
  await run('git grep -n nothinghere');
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain('열쇠');
});
