import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { parseOrganLog, registerWorkCanvasCommands } from '../../cli/work-canvas-cli.js';
import { renderReplayPage, replayModel } from './replay-page.js';

const events = parseOrganLog(readFileSync(new URL('./fixtures/replay-page.events-g1.jsonl', import.meta.url), 'utf8'));
test('builds ordered replay frames and an accurate summary from a recording', () => {
  const m = replayModel(events);
  expect(m.frames.map(f => f.type)).toEqual(['organ.formed','member.joined','member.joined','assign','node.started','signal.sent','unknown event','node.done','human.replied']);
  expect(m.frames[3]).toMatchObject({ from: 'captain', to: 'worker', action: 'handoff' });
  expect(m.frames[5]?.action).toBe('refusal'); expect(m.frames[7]?.action).toBe('');
  expect(replayModel([{ type: 'node.done', node: 'verify' }]).frames[0]?.action).toBe('check-unknown');
  expect(m.summary).toMatchObject({ runId: 'run-1', organ: 'booth', generation: '1', humanInputs: 1, eventCount: 9, units: [{ id: 'u1', title: 'Build booth', pr: '42' }] });
  expect(m.summary.members).toHaveLength(2);
  expect(m.summary.members[1]).toMatchObject({ label: 'Design', color: '#aa3377', role: 'design', body: '', brain: 'terra', model: 'model-a' });
});
test('counts recorded human answers without double counting memory or answer signals', () => {
  const m = replayModel([{type:'human.replied'}, {type:'signal.sent', kind:'answer'}, {type:'human.answered'}, {type:'memory.saved', stats:{humanTouches:3}}, {type:'consistency-check', checks:[{ok:true}]}]);
  expect(m.summary).toMatchObject({humanInputs:2, humanTouches:3, recordedTouches:3});
  expect(m.frames.map(f => f.type)).toEqual(['human.replied','signal.sent','human.answered','memory.saved','consistency-check']);
  expect(m.frames[4]?.action).toBe('check');
  expect(replayModel([{type:'consistency-check', checks:[{ok:false}]}]).frames[0]?.action).toBe('check-failed');
});
test('offline HTML redacts secrets and escapes untrusted recording data', () => {
  const html = renderReplayPage([...events, { type: 'future', say: '</script><img src=x onerror=alert(1)> /Users/alice/private sk-abcdefghijkl Bearer abcdefghi token=abc123', nested: { api_key: 'private-value', path: '/home/bob/key' } }]);
  expect(html).not.toMatch(/https?:\/\//i);
  expect(html).not.toContain('/Users/alice'); expect(html).not.toContain('/home/bob');
  expect(html).not.toContain('sk-abcdefghijkl'); expect(html).not.toContain('abcdefghi'); expect(html).not.toContain('abc123'); expect(html).not.toContain('private-value');
  expect(html).not.toContain('</script><img'); expect(html).toContain('\\u003c/script\\u003e');
  expect(html).toContain('Made with Elanous'); expect(html).toContain('Human hands:');
});
test('redacts provider credentials and private key fields in the complete recording', () => {
  const html = renderReplayPage([{type:'signal.sent', note:'gho_abcdefghijklmnop AKIA1234567890ABCDEF ~/.ssh/id_ed25519 $HOME/.config/credentials ${HOME}/.secret', nested:{private_key:'private-material'}}]);
  expect(html).not.toContain('gho_abcdefghijklmnop');
  expect(html).not.toContain('AKIA1234567890ABCDEF');
  expect(html).not.toContain('private-material');
  expect(html).not.toContain('~/.ssh');
  expect(html).not.toContain('$HOME/.config');
  expect(html).not.toContain('${HOME}/.secret');
});
test('redacts cookies in fields and in header text', () => {
  const html = renderReplayPage([{ type: 'signal.sent', say: 'Cookie: sid=text-one; theme=text-two\nnext line stays', headers: { cookie: 'sid=field-one', 'Set-Cookie': ['sid=field-two; Path=/'] } }]);
  for (const secret of ['text-one', 'text-two', 'field-one', 'field-two']) expect(html).not.toContain(secret);
  expect(html).toContain('next line stays');
});
test('replay without export still sends the recorded events to the daemon', async () => {
  let request: RequestInit | undefined; const output: string[] = [];
  const p = new Command(); p.exitOverride();
  registerWorkCanvasCommands(p, { baseUrl: () => 'http://localhost', token: () => 'test', out: l => output.push(l), fetch: (async (_url: unknown, init?: RequestInit) => { request = init; return new Response(JSON.stringify({ appended: 9, lastSeq: 9 })); }) as typeof fetch });
  await p.parseAsync(['node','eln','organs','replay',new URL('./fixtures/replay-page.events-g1.jsonl', import.meta.url).pathname]);
  expect(JSON.parse(String(request?.body))).toMatchObject({ reset: true, events });
  expect(output).toEqual(['replayed 9 events into booth (last seq 9)']);
});

test('redacts credential and private key assignments in free text throughout the exported HTML', () => {
  const html = renderReplayPage([{type:'signal.sent', say:'credential=cred123 private_key=key123', nested:['CREDENTIAL: other456', 'PRIVATE-KEY = another789']}]);
  for (const secret of ['cred123', 'key123', 'other456', 'another789']) expect(html).not.toContain(secret);
  expect(html).toContain('credential=[redacted]');
});
test('redacts quoted credential assignments from the entire exported page', () => {
  const html = renderReplayPage([{type:'signal.sent', say:`credential="cred123" private_key='key123'`, nested:[`TOKEN='two words'`, `secret="quoted value"`]}]);
  for (const secret of ['cred123', 'key123', 'two words', 'quoted value']) expect(html).not.toContain(secret);
});

test('orders reversed JSON and JSONL recordings by recorded sequence without mutating input', () => {
  const reversed = [...events].reverse();
  for (const text of [JSON.stringify(reversed), reversed.map(e => JSON.stringify(e)).join('\n')]) {
    const parsed = parseOrganLog(text);
    const model = replayModel(parsed);
    expect(model.frames.map(f => f.type)).toEqual(replayModel(events).frames.map(f => f.type));
    expect(model.summary).toEqual(replayModel(events).summary);
    expect(parsed[0]?.seq).toBe(9);
  }
});

test('redacts Basic authorization in every recording string', () => {
  const html = renderReplayPage([{type:'signal.sent', say:'Authorization: Basic dXNlcjpwYXNz', nested:['authorization=basic c2VjcmV0']}]);
  expect(html).not.toContain('dXNlcjpwYXNz');
  expect(html).not.toContain('c2VjcmV0');
});
test('export refuses an existing index without changing it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'replay-conflict-')); mkdirSync(join(dir, 'out'));
  const index = join(dir, 'out', 'index.html'); writeFileSync(index, 'original');
  const errors: string[] = []; let exit = 0; const p = new Command();
  registerWorkCanvasCommands(p, {err: l => errors.push(l), setExitCode: c => { exit = c; }});
  await p.parseAsync(['node','eln','organs','replay',new URL('./fixtures/replay-page.events-g1.jsonl', import.meta.url).pathname,'--export',join(dir, 'out')]);
  expect(exit).toBe(1); expect(errors.join(' ')).toContain('export failed'); expect(readFileSync(index, 'utf8')).toBe('original');
});
test('verification status requires explicit recorded results', () => {
  const m = replayModel([{type:'node.done',node:'verify',result:{ok:true}}, {type:'node.done',node:'verify',result:{ok:false}}, {type:'node.done',node:'verify'}, {type:'consistency-check',checks:[{ok:false}]}, {type:'consistency-check',checks:[]}]);
  expect(m.frames.map(f => f.action)).toEqual(['check','check-failed','check-unknown','check-failed','check-unknown']);
});
test('summary distinguishes recorded touches from human input events and defines denominator', () => {
  const html = renderReplayPage([{type:'human.input'}, {type:'memory.saved',stats:{humanTouches:3}}]);
  expect(replayModel([{type:'human.input'}, {type:'memory.saved',stats:{humanTouches:3}}]).summary).toMatchObject({humanInputs:1,humanTouches:3,eventCount:2});
  expect(html).toContain('recorded touches / all recorded events');
  expect(html).toContain('Human input events:');
});

test('the exported page carries none of the reviewed secret forms (shared redactor)', () => {
  const secrets = ['npm_AbCdEf123456GhIjKl7890', 'Sup3rS3cretPw', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'pw4user', 'AIzaSyA1234567890abcdefghijklmnopqrstuv', 'glpat-AbCdEfGhIjKlMnOpQrSt', 'tok9876543210abcdef'];
  const html = renderReplayPage([{ type: 'signal.sent', say: `NPM_TOKEN=${secrets[0]} DB_PASSWORD=${secrets[1]} aws_secret_access_key=${secrets[2]}`, nested: [`postgres://user:${secrets[3]}@db.internal:5432/app`, `key ${secrets[4]}`, `gitlab ${secrets[5]}`, `Authorization: Token ${secrets[6]}`] }]);
  for (const secret of secrets) expect(html).not.toContain(secret);
});
