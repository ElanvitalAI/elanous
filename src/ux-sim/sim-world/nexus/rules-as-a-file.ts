// RULES-AS-A-FILE — owner API export and selective import across two computers.
import { join } from 'node:path';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RULES-AS-A-FILE', title: 'Export and import rule settings safely',
  async run(ctx) {
    const first = createEventRulesApi({ dir: join(ctx.universeRoot, 'first'), root: ctx.universeRoot, hands: {} as never });
    const second = createEventRulesApi({ dir: join(ctx.universeRoot, 'second'), root: ctx.universeRoot, hands: {} as never });
    const send = (api: typeof first, body: object) => api.owner(new Request('http://localhost/', { method: 'POST', body: JSON.stringify(body) }));
    try {
      const made = await (await send(first, { do: 'add', rule: { name: 'Example', trigger: 'server', action: 'notify' } })).json() as { key: string; rule: { id: string } };
      await send(first, { do: 'try', id: made.rule.id });
      await send(first, { do: 'on', id: made.rule.id });
      await first.eventIn(new Request('http://localhost/', { method: 'POST', headers: { 'x-event-key': made.key }, body: JSON.stringify({ message: 'private-event-value' }) }), true);
      const response = await send(first, { do: 'export-settings' }), text = await response.text();
      if (response.status !== 200) return simWorldFailure(`expected export status 200; observed ${response.status}: ${text}`);
      if (text.includes(made.key) || text.includes(made.rule.id) || text.includes('private-event-value')) return simWorldFailure('expected no key, address id or event value in export');
      const preview = await (await send(second, { do: 'preview-settings', file: text })).json() as { count: number; rules: { name: string }[] };
      if (preview.count !== 1 || preview.rules[0]?.name !== 'Example') return simWorldFailure(`expected one Example setting; observed ${JSON.stringify(preview)}`);
      const result = await (await send(second, { do: 'import-settings', file: text, selection: [{ index: 0, duplicate: 'both' }] })).json() as { imported?: { key: string; rule: { name: string; id: string; on: boolean; tried: boolean; action: string } }[] };
      const imported = result.imported?.[0];
      if (!imported || imported.rule.name !== 'Example' || imported.rule.action !== 'notify' || imported.rule.on || imported.rule.tried || imported.key === made.key || imported.rule.id === made.rule.id) return simWorldFailure(`expected new disabled untested Example; observed ${JSON.stringify(result)}`);
      const skipped = await (await send(second, { do: 'import-settings', file: text, selection: [{ index: 0, duplicate: 'skip' }] })).json() as { imported: unknown[] };
      if (skipped.imported.length !== 0) return simWorldFailure('expected duplicate skip');
      const both = await (await send(second, { do: 'import-settings', file: text, selection: [{ index: 0, duplicate: 'both' }] })).json() as { imported: unknown[] };
      if (both.imported.length !== 1) return simWorldFailure('expected duplicate kept both');
      const replaced = await (await send(second, { do: 'import-settings', file: text, selection: [{ index: 0, duplicate: 'replace' }] })).json() as { imported: unknown[] };
      const list = await (await second.owner(new Request('http://localhost/'))).json() as { rules: unknown[] };
      if (replaced.imported.length !== 1 || list.rules.length !== 1) return simWorldFailure(`expected duplicate replacement; observed ${list.rules.length} rules`);
      const altered = JSON.parse(text) as { payload: string }; altered.payload += ' ';
      const bad = await send(second, { do: 'import-settings', file: JSON.stringify(altered), selection: [{ index: 0, duplicate: 'replace' }] });
      if (bad.status !== 400 || !(await bad.text()).includes('checksum')) return simWorldFailure('expected altered file refused with checksum reason');
      ctx.recorder.event('rule-settings-imported', { count: 1 });
      return { ok: true };
    } finally { first.stop(); second.stop(); }
  },
}];
