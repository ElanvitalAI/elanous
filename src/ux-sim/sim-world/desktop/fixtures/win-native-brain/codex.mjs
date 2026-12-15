#!/usr/bin/env bun
import assert from 'node:assert/strict';
import { appendFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
if (argv[0] === '--version') {
  console.log('codex-cli 9999.0.0');
  process.exit(0);
}
assert.equal(argv[0], 'app-server');
const receipt = join(import.meta.dirname, 'stdio.jsonl');
const threadId = 'fixture-thread';
const write = (message) => process.stdout.write(JSON.stringify(message) + '\n');
let initialized = false;
let threadStarted = false;

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result) => write({ id, result });
  switch (method) {
    case 'initialize':
      appendFileSync(receipt, JSON.stringify({ pid: process.pid, method, executable: realpathSync(process.env.SIM_CODEX_WRAPPER ?? process.argv[1]), argv }) + '\n');
      initialized = true;
      reply({});
      break;
    case 'thread/start':
      assert.ok(initialized);
      threadStarted = true;
      reply({ thread: { id: threadId } });
      break;
    case 'turn/start': {
      assert.ok(threadStarted);
      assert.equal(params.threadId, threadId);
      assert.equal(params.input.length, 1);
      const [{ type, text }] = params.input;
      assert.equal(type, 'text');
      assert.ok(text === 'verify sign-in' || text === 'hello');
      appendFileSync(receipt, JSON.stringify({ pid: process.pid, method, text }) + '\n');
      const turn = { id: 'fixture-turn', status: 'completed' };
      reply({ turn: { ...turn, status: 'inProgress' } });
      write({ method: 'item/agentMessage/delta', params: { threadId, turnId: turn.id, itemId: 'fixture-message', delta: 'Hello from Codex.' } });
      write({ method: 'turn/completed', params: { threadId, turn } });
      break;
    }
    default:
      if (id !== undefined) write({ id, error: { code: -32601, message: 'Unexpected fixture request: ' + method } });
  }
}
