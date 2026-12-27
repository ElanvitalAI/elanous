import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer as createNetServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { elsHostName, elsSocketPath } from '../../../els/protocol.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { runDeviceFanout } from '../../../els/fanout.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-FANOUT-ONE-SENTENCE-PROOF',
  title: 'One instruction, two OSes, one unreachable hand and one card',
  async run(ctx) {
    const ledgerPath = resourceLedgerPath(ctx.universeRoot);
    const [local, peer, vm, excluded] = Array.from({ length: 4 }, () => 'sim-' + randomUUID()) as [string, string, string, string];
    for (const host of [local, peer, vm, excluded]) {
      const result = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'desktop proof',
        addTags: [host === excluded ? 'role:test' : 'role:els', host === local ? 'os:macos' : 'os:linux',
          host === vm ? 'cloud:gcp' : 'cloud:local'] }, { ledgerPath });
      assert.equal(result.result, 'applied', result.why);
    }
    const sentence = '열린 탭 수를 알려줘';
    const calls: string[] = [];
    const instructions: string[] = [];
    let active = 0, peak = 0;
    const card = await runDeviceFanout(ctx.universeRoot, 'role:els', sentence, {
      localNames: [local],
      async read(hand, instruction) {
        calls.push(hand.host);
        instructions.push(instruction);
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        if (hand.host === peer) throw Error('offline\nsecret');
        return { panes: hand.host === local ? [{ ws: 'w', tab: 'a', title: 'secret' }, { ws: 'w', tab: 'a' }] : [] };
      },
    });
    assert.deepEqual(calls.sort(), [local, peer, vm].sort());
    assert.deepEqual(instructions, [sentence, sentence, sentence]);
    assert.equal(peak, 3);
    assert.equal(card.metric, 'tabs');
    assert.equal(card.receipts.length, 3);
    const rows = new Map(card.receipts.map(row => [row.host, row]));
    assert.equal(rows.get(local)?.count, 1);
    assert.equal(rows.get(vm)?.count, 0);
    assert.equal(rows.get(peer)?.reason, 'unreachable');
    assert.deepEqual(new Set(card.receipts.map(r => r.os)), new Set(['macos', 'linux']));
    assert.deepEqual(new Set(card.receipts.map(r => r.route)), new Set(['local', 'tailnet', 'vm']));
    assert(!JSON.stringify(card).includes('secret'));
    ctx.recorder.event('desktop.fanout-card', { peak, card });

    // PROMISE-KEPT-RTCU-FANOUT-ONE-SENTENCE: a composite instruction also fans out in parallel across all three hands.
    const composite = '열린 창을 확인하고 상태를 보고해';
    const handCalls: string[] = [];
    const handInstructions: string[] = [];
    let handActive = 0, handPeak = 0;
    const handCard = await runDeviceFanout(ctx.universeRoot, 'role:els', composite, {
      localNames: [local],
      async read(hand, instruction) {
        handCalls.push(hand.host);
        handInstructions.push(instruction);
        handPeak = Math.max(handPeak, ++handActive);
        await Promise.resolve();
        handActive--;
        if (hand.host === peer) throw Error('offline\nsecret');
        return { ok: true, detail: 'secret' };
      },
    });
    assert.deepEqual(handCalls.sort(), [local, peer, vm].sort());
    assert.deepEqual(handInstructions, [composite, composite, composite]);
    assert.equal(handPeak, 3);
    assert.equal(handCard.metric, 'instruction');
    assert.equal(handCard.status, 'partial');
    assert.equal(handCard.receipts.length, 3);
    const handRows = new Map(handCard.receipts.map(row => [row.host, row]));
    assert.equal(handRows.get(local)?.ok, true);
    assert.equal(handRows.get(vm)?.ok, true);
    assert.equal(handRows.get(peer)?.reason, 'unreachable');
    assert.equal(handCard.results.length, 2);
    assert(!JSON.stringify(handCard).includes('secret'));
    ctx.recorder.event('desktop.fanout-instruction-card', { handPeak, handCard });
    await proveTransport(ctx.recorder);
    return { ok: true };
  },
}];

// Controlled endpoints only: no real device is operated before the screen-ledger gate.
async function proveTransport(recorder: { event: (...args: any[]) => void }) {
  const root = mkdtempSync(join('/tmp', 'fan-'));
  const local = elsHostName();
  const peer = `peer-${randomUUID()}`;
  const vm = `vm-${randomUUID()}`;
  const ledgerPath = resourceLedgerPath(root);
  const instruction = '열린 창을 확인하고 상태를 보고해';
  const delivered: Array<{ endpoint: string; text: unknown; target: unknown }> = [];
  const arrivals: string[] = [];
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const arrive = async (name: string) => {
    arrivals.push(name);
    if (arrivals.length === 3) release();
    await barrier;
  };
  const localServer = createNetServer(socket => {
    let buffered = '';
    socket.on('data', chunk => {
      buffered += chunk.toString();
      let end: number;
      while ((end = buffered.indexOf('\n')) !== -1) {
        const request = JSON.parse(buffered.slice(0, end));
        buffered = buffered.slice(end + 1);
        if (request.op === 'auth') socket.write(JSON.stringify({ exitCode: 0, message: 'auth: ok' }) + '\n');
        else if (request.op === 'ls') void arrive('local').then(() => socket.write(JSON.stringify({ exitCode: 0, message: JSON.stringify({ panes: [{ pane: 'local-pane', state: 'running' }] }) }) + '\n'));
        else if (request.op === 'do') {
          delivered.push({ endpoint: 'local', text: request.text, target: request.pane });
          socket.write(JSON.stringify({ exitCode: 0, message: 'ok' }) + '\n');
        }
      }
    });
  });
  const remoteServer = createHttpServer(async (req, res) => {
    if (req.url === '/els/ls') {
      const name = 'vm';
      await arrive(name);
      res.end(JSON.stringify({ panes: [{ address: 'w/t/p', state: 'running' }] }));
    } else if (req.url === '/els/do' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      delivered.push({ endpoint: 'vm', text: request.text, target: request.address });
      res.end(JSON.stringify({ ok: true }));
    } else { res.statusCode = 404; res.end('{}'); }
  });
  const downServer = createHttpServer(async (_req, res) => {
    await arrive('peer');
    res.statusCode = 503;
    res.end('{}');
  });
  try {
    mkdirSync(join(root, 'els'), { recursive: true });
    for (const [host, os, cloud] of [[local, 'macos', 'local'], [peer, 'linux', 'local'], [vm, 'linux', 'gcp']]) {
      const result = writeHost({ op: 'add', host: host!, health: 'ready', by: 'GUARDIAN', reason: 'transport proof',
        addTags: ['role:els', `os:${os}`, `cloud:${cloud}`] }, { ledgerPath });
      assert.equal(result.result, 'applied', result.why);
    }
    await Promise.all([
      new Promise<void>(resolve => localServer.listen(elsSocketPath(root), resolve)),
      new Promise<void>(resolve => remoteServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>(resolve => downServer.listen(0, '127.0.0.1', resolve)),
    ]);
    const port = (server: typeof remoteServer) => (server.address() as { port: number }).port;
    writeFileSync(join(root, 'els', 'hosts.json'), JSON.stringify({ hosts: [
      { name: peer, baseUrl: `http://127.0.0.1:${port(downServer)}` },
      { name: vm, baseUrl: `http://127.0.0.1:${port(remoteServer)}`, route: 'vm' },
    ] }));
    const card = await runDeviceFanout(root, 'role:els', instruction);
    assert.deepEqual(arrivals.sort(), ['local', 'peer', 'vm'], 'all three listing requests must overlap');
    assert.deepEqual(delivered.sort((a, b) => a.endpoint.localeCompare(b.endpoint)), [
      { endpoint: 'local', text: instruction, target: 'local-pane' },
      { endpoint: 'vm', text: instruction, target: 'w/t/p' },
    ], 'expected instruction delivery to both reachable endpoints');
    assert.equal(card.metric, 'instruction');
    assert.equal(card.status, 'partial');
    assert.equal(card.receipts.length, 3);
    assert.equal(card.results.length, 2);
    const rows = new Map(card.receipts.map(row => [row.host, row]));
    assert.equal(rows.get(local)?.ok, true);
    assert.equal(rows.get(vm)?.ok, true);
    assert.equal(rows.get(peer)?.reason, 'unreachable');
    assert.deepEqual(new Set(card.receipts.map(row => row.route)), new Set(['local', 'tailnet', 'vm']));
    assert.deepEqual(new Set(card.receipts.map(row => row.os)), new Set(['macos', 'linux']));
    assert(!JSON.stringify(card).includes(instruction));
    recorder.event('desktop.fanout-transport-card', { card });
  } finally {
    release();
    await Promise.all([localServer, remoteServer, downServer].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    rmSync(root, { recursive: true, force: true });
  }
}
