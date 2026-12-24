// Offload entry: inputs are immutable objects in the check server's temporary clone.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrInfo } from '../land-graph.js';

const root = mkdtempSync(join(tmpdir(), 'head-move-remote-'));
process.env.ELANOUS_STATE_DIR = root;
process.env.ELANOUS_CONFIG_DIR = root;
try {
  const { pr, main, green } = JSON.parse(process.argv[2] ?? '') as { pr: PrInfo; main: string; green: boolean }; // not-policy: first script argument
  if (!pr?.headRef || !/^[0-9a-f]{40}$/u.test(pr.head) || !/^[0-9a-f]{40}$/u.test(main)) throw Error('invalid pinned input');
  const sm = await import('./live.js');
  const { runSmartMergeGraph } = await import('./body.js');
  const policy = sm.loadSmartMergeGraphPolicy();
  const { relayUrlHere } = await import('../../llm/brain-relay/serve-facts.js');
  const { liveRelayPolicy } = await import('../../llm/brain-relay/policy.js');
  const backend = relayUrlHere() ? liveRelayPolicy(root).policy.order[0] : undefined; // not-policy: first configured relay backend
  const relay = backend ? (await import('../../llm/brain-relay/client.js')).makeHqRelayProvider(backend, { fallback: async () => null }) : null;
  const brain = relay ? sm.doorResolveWith(policy, { async complete(system, user) {
    let text = '';
    for await (const chunk of relay.chat([{ role: 'system', content: system }, { role: 'user', content: user }], {})) text += chunk; // Wait for the relay's complete answer before verifying the resolution.
    return { text, model: backend! };
  } }) : null;
  const cards: unknown[] = [], lessons: unknown[] = [], handoffs: unknown[] = [];
  const env = { ...sm.liveEnv(process.cwd(), root), expectedHead: pr.head, pinnedMain: main, pushToPr: false, deltaChecks: green };
  const live = sm.liveBoundaries({ repo: process.cwd(), stateRoot: root, by: policy.card.ownerFallback, focusedHosts: [],
    resolvePr: async () => ({ ok: true, pr: pr.number, head: pr.head, branch: pr.headRef!, body: pr.body ?? '' }) }, policy);
  const result = await runSmartMergeGraph(pr.number, env, { ...live, brain: name => name === 'door' ? brain : null, fixup: undefined, intent: undefined,
    card: c => { cards.push(c); }, lesson: l => { lessons.push(l); }, handoff: h => { handoffs.push(h); } }, policy, { root });
  const receipt = result.receiptPath ? JSON.parse(readFileSync(result.receiptPath, 'utf8')) : null;
  console.log(JSON.stringify({ result, receipt, cards, lessons, handoffs }));
} catch (e) {
  console.log(JSON.stringify({ error: String(e) }));
} finally { rmSync(root, { recursive: true, force: true }); }
