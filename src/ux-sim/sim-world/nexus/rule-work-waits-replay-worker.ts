// Two senders enter the real event door against one on-disk rule store.
import { existsSync, writeFileSync } from 'node:fs';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';

const [root, dir, key, ready, release] = process.argv.slice(2);
if (!root || !dir || !key || !ready || !release) throw new Error('missing worker argument');
const api = createEventRulesApi({ root, dir, hands: { notify() {}, keep() {}, async work() { throw new Error('work needs approval'); }, asks() {}, answered() {} } });
writeFileSync(ready, 'ready');
while (!existsSync(release)) await Bun.sleep(5);
const response = await api.eventIn(new Request(`http://local/v1/event-rules/in/${key}`, { method: 'POST', headers: { 'x-event-id': 'empty-once' }, body: '{"id":"three"}' }), true);
process.stdout.write(JSON.stringify({ status: response.status, body: await response.json() }));
process.exit(0);
