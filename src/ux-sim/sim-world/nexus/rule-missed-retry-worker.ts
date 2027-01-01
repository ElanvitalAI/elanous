// Two independent owner processes race at the shipped entry. The process exits immediately after its reply,
// simulating a cut between accepting a press and finishing its asynchronous runner.
import { writeFileSync, existsSync } from 'node:fs';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';

const [root, dir, id, clock, ready, release] = process.argv.slice(2);
if (!root || !dir || !id || !clock || !ready || !release) throw new Error('missing worker argument');
const api = createEventRulesApi({ root, dir, now: () => Number(clock), hands: {
  notify: () => {}, keep: async () => {}, asks: () => {}, answered: () => {},
  work: async () => { throw new Error('work must await approval'); },
} });
writeFileSync(ready, 'ready');
while (!existsSync(release)) await Bun.sleep(5);
const response = await api.owner(new Request('http://x/v1/event-rules', { method: 'POST', body: JSON.stringify({ do: 'again', id }) }));
const body = await response.text();
process.stdout.write(JSON.stringify({ status: response.status, body: JSON.parse(body) }));
process.exit(0);
