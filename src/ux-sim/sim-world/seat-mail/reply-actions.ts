import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveProfilePorts } from '../../../kit/agent-rights/live.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { answerOwnInbox } from '../../../loop-agent/own-inbox.js';
import { voiceAgent, type VoiceCmd } from '../../../loop-agent/runtime.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

function writeReplyScenario(kind: 'valid' | 'malformed' | 'truncated' | 'object-actions'): SimWorldScenario {
  const malformedReply = kind !== 'valid';
  return {
    id: kind === 'object-actions' ? 'SEAT-REPLY-ACTIONS-OBJECT' : kind === 'truncated' ? 'SEAT-REPLY-ACTIONS-TRUNCATED' : malformedReply ? 'SEAT-REPLY-ACTIONS-MALFORMED' : 'SEAT-REPLY-ACTIONS-EXECUTED',
    title: malformedReply ? 'A malformed COS reply reports its proposed write without running it'
      : 'COS mail reports failed and skipped writes without claiming completion',
    run: async (ctx) => {
      const root = ctx.universeRoot;
      const now = new Date('2026-12-07T08:38:00Z');
      const card = loadCard('steward-mail');
      const written = join(root, 'capacity-copy.md');
      const missing = join(root, 'capacity-cos-0900.md');
      const skipped = join(root, 'capacity-skipped.md');
      const claim = 'I wrote both capacity reports.';
      const writeMissing: VoiceCmd = { cmd: 'write', path: '{state}/capacity-cos-0900.md', content: 'capacity evidence' };
      const actions: VoiceCmd[] = malformedReply ? [writeMissing] : [
        { cmd: 'write', path: '{state}/capacity-copy.md', content: 'capacity evidence' },
        writeMissing,
        ...[1, 2, 3, 4].map((i): VoiceCmd =>
          ({ cmd: 'write', path: `{state}/copy-${i}.md`, content: 'capacity evidence' })),
        { cmd: 'write', path: '{state}/capacity-skipped.md', content: 'capacity evidence' },
      ];
      const response = JSON.stringify({ reply: kind === 'malformed' ? { text: claim } : claim, actions: kind === 'object-actions' ? writeMissing : actions });
      const truncated = String.raw`{"reply":${JSON.stringify(claim)},"act\u0069ons":[{"cmd":"other","args":[[]]},${JSON.stringify(writeMissing).replace('"write"', String.raw`"wr\u0069te"`)}`;
      const profile = liveProfilePorts(root, { now: () => now });
      const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => now });
      let writeAttempts = 0;
      let actionTokens: string[] = [];
      try {
        const id = store.post({ from: card.supervisor, to: card.address, kind: 'request', intent: 'request', body: 'Write both capacity reports.' }).id;
        await answerOwnInbox({
          address: card.address, store, l0: card.supervisor, now,
          voice: async (msg) => {
            const result = await voiceAgent({
              card, now, situation: '', primer: '',
              body: { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} },
              ports: {
                memory: fileAgentMemory(root, card.id, card.supervisor),
                beat: () => {}, post: () => null,
                llm: { complete: async () => ({ model: 'fake', text: kind === 'truncated' ? truncated : response }) },
                profile: {
                  ...profile,
                  writeFile(path, content) {
                    writeAttempts++;
                    if (path === profile.realPath(missing)) throw new Error('synthetic write failure');
                    profile.writeFile(path, content);
                  },
                },
              },
            }, msg);
            actionTokens = result.actions;
            return result;
          },
        });
        const reply = store.list(card.supervisor).find((row) => row.replyTo === id)?.body ?? '';
        const copy = existsSync(written) ? readFileSync(written, 'utf8') : null;
        const missingExists = existsSync(missing);
        const skippedExists = existsSync(skipped);
        const observed = { copy, missingExists, skippedExists, writeAttempts, actionTokens, reply };
        ctx.recorder.event('seat-reply-write-outcome', observed);
        const expectedCount = malformedReply ? 1 : 2;
        if (copy === (malformedReply ? null : 'capacity evidence') && !missingExists && !skippedExists
          && reply.startsWith(`Write actions not executed: ${expectedCount}.`)
          && (kind === 'truncated' || reply.includes('capacity-cos-0900.md')) && (malformedReply || reply.includes('capacity-skipped.md'))
          && actionTokens.includes(`unexecuted:write:${expectedCount}`)
          && writeAttempts === (malformedReply ? 0 : 6) && !reply.includes(claim)) return { ok: true };
        return { ok: false, reason: 'delivered reply must report unexecuted writes and omit the completion claim', diff: JSON.stringify(observed) };
      } finally {
        store.close();
      }
    },
  };
}

export const replyActionScenarios = (['valid', 'malformed', 'truncated', 'object-actions'] as const).map(writeReplyScenario);
