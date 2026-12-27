import { readFileSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBusCommands } from '../../../cli/bus-cli.js';
import { decisionBusPolicyOf, unreadDecisionCard } from '../../../kit/decision-bus/index.js';
import { decisionBusSync } from '../../../loops/trigger-nodes.js';
import { busAck, busPost, readAcks } from '../../../op-context-bus/bus.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-14T12:00:00Z');
const TRIGGER = new URL('../../../../graphs/triggers/decision-bus.yaml', import.meta.url);

function fixture(ctx: SimWorldScenarioContext) {
  const graph = readGraphFile(fileURLToPath(TRIGGER)) as {
    entry_node: string;
    nodes: Array<{ node_id: string; input?: Record<string, unknown> }>;
  };
  const input = graph.nodes.find(node => node.node_id === graph.entry_node)?.input;
  if (!input) throw new Error('Missing decision-bus sync policy');
  const policy = decisionBusPolicyOf(input);
  const director = policy.readerAliases?.[0];
  if (!director) throw new Error('Missing decision-bus reader alias');
  const root = ctx.universeRoot;
  const ids = Array.from({ length: 10 }, (_, i) => {
    const result = busPost(root, { from: 'DECISIONS', type: 'decision', body: `Decision pointer ${ctx.seed}:${i}` },
      { space: policy.space, now: NOW.getTime() - (policy.unreadH + 1) * 3_600_000 + i });
    if (result.kind !== 'posted') throw new Error('Expected a new decision pointer');
    return result.entry.id;
  });
  return { root, input, policy, director, ids };
}

function verify(ctx: SimWorldScenarioContext, actual: Record<string, unknown>, expected: object): SimWorldScenarioOutcome {
  ctx.recorder.event('decision-bus:op-cursor', actual);
  return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
    : { ok: false, diff: `Expected ${JSON.stringify(expected)}; received ${JSON.stringify(actual)}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DECISION-BUS-OP-CURSOR',
    title: 'A Director ack through the final HQ decision clears the OP unread card',
    async run(ctx) {
      const { root, policy, director, ids } = fixture(ctx);
      const before = unreadDecisionCard(root, policy, NOW.getTime());
      busAck(root, ids[9]!, director, { space: policy.space, now: NOW.getTime() });
      return verify(ctx, { before: before?.ids.length, recipient: before?.to, after: unreadDecisionCard(root, policy, NOW.getTime()) },
        { before: 10, recipient: 'OP', after: null });
    },
  },
  {
    id: 'DECISION-BUS-OP-CURSOR-EDGES',
    title: 'Partial and undeclared readers, legacy policy, and the Director write boundary',
    async run(ctx) {
      const { root, input, policy, director, ids } = fixture(ctx);
      busAck(root, ids[4]!, director, { space: policy.space, now: NOW.getTime() });
      busAck(root, ids[9]!, 'TC', { space: policy.space, now: NOW.getTime() });
      const { reader_aliases: _, ...legacyInput } = input;
      const errors: string[] = [];
      const exitCodes: number[] = [];
      const cli = new Command();
      registerBusCommands(cli, {
        callerSeat: () => policy.reader, verifyProxy: () => ({ ok: true }), stateRoot: () => root,
        out: () => {}, err: line => errors.push(line), setExitCode: code => exitCodes.push(code),
      });
      cli.parse(['bus', 'ack', ids[9]!, '--as', policy.reader, '--space', policy.space], { from: 'user' });
      const partial = unreadDecisionCard(root, policy, NOW.getTime());
      const legacy = unreadDecisionCard(root, decisionBusPolicyOf(legacyInput), NOW.getTime());
      return verify(ctx, {
        remaining: partial?.ids.map(id => ids.indexOf(id)), recipient: partial?.to,
        legacyCount: legacy?.ids.length, errors, exitCodes, writers: readAcks(root, policy.space).map(ack => ack.by),
      }, {
        remaining: [5, 6, 7, 8, 9], recipient: 'OP', legacyCount: 10,
        errors: ['bus: this process is the CLAUDE-OP session — it writes as CLAUDE-OP only'],
        exitCodes: [2], writers: ['CLAUDE-OP', 'TC'],
      });
    },
  },
  {
    id: 'DECISION-BUS-OP-CURSOR-EVENT',
    title: 'The live decision-bus sweep reports zero overdue HQ decisions after Director ack',
    async run(ctx) {
      const { root, input, policy, director, ids } = fixture(ctx);
      busAck(root, ids[9]!, director, { space: policy.space, now: NOW.getTime() });
      const reports = [];
      for (const minutes of [0, 30, 60]) {
        const report = await decisionBusSync({
          input: { stage: 'live', vars: { stateRoot: root, seatState: join(root, 'seat-state') } },
          nodeInput: input,
        }, { now: new Date(NOW.getTime() + minutes * 60_000), git: null });
        reports.push({ outcome: report.outcome, card: report.card });
      }
      const clear = { outcome: 'ok', card: { overdue: 0, messageId: null, key: null } };
      return verify(ctx, { reports }, { reports: [clear, clear, clear] });
    },
  },
];
