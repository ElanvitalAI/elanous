import { expect, test } from 'bun:test';
import { simWorldScenarios } from './office-i18n-ko-en.js';
import { isOfficeSurface, lintOfficeSource } from '../../../../scripts/office-i18n-lint.js';
import { officeCatalog } from '../../../../apps/desktop/src/office/i18n.js';

for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    const events: string[] = [];
    const result = await scene.run({ recorder: { event: (name: string) => events.push(name) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).not.toEqual([]);
  });
}

test('UI boundaries include future cells and reject literal, JSX, template and dynamic keys', () => {
  for (const path of ['apps/desktop/src/office/card.ts', 'apps/pwa/src/office-card.tsx',
    'apps/desktop/src/helpdesk.html', 'src/ui/rollout/card.ts']) expect(isOfficeSurface(path)).toBe(true);
  expect(isOfficeSurface('src/kit/host-readiness/rollout.ts')).toBe(false);
  for (const source of ['const title = "Office";', 'const title = `Office ${count}`;',
    'const el = <p>Office</p>;', 'const el = <p title="Office" />;', 'officeText(locale, key);',
    'officeText(locale, "office.absent");', 'node.textContent = "Office";', 'image.alt = "Office";',
    'node.setAttribute("aria-label", "Office");', 'node.setAttribute("title", `Office ${count}`);',
    'element("p", "Office");', 'const key = "office.absent";', 'node.textContent = `${count} PCs`;',
    'node.textContent = "running";', 'node.textContent = ok ? "done" : label;', 'const el = <p title="office" />;', 'const el = <p>{ok ? "done" : label}</p>;',
    'const row = { label: "office" };', 'node.append("done");']) {
    expect(lintOfficeSource('card.tsx', source, officeCatalog)).not.toEqual([]);
  }
  for (const source of ['officeText(locale, "office.title");', 'element("h2", "office.title");',
    'node.setAttribute("role", "status");', 'node.style.position = "relative";', 'if (row.status === "failed") retry();',
    'node.textContent = `${count}${unit}`;',
    'const state = { step: "", connection: "needs-human" };', 'return ok ? "live" : "disconnected";', 'const el = <p role="status" />;']) {
    expect(lintOfficeSource('card.ts', source, officeCatalog)).toEqual([]);
  }
});
