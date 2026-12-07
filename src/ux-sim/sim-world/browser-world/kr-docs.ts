import { copyFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { WorldBridge } from '../../../browser-world/bridge.js';
import { readHangulRfp, runKrDocs, type KrDocsEffects } from '../../../browser-world/kr-docs.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import type { SimWorldScenario } from '../types.js';

const filename = 'nurion-rfp.hwp';
export const nurionFixture = resolve(import.meta.dir, '../../../../test/fixtures/kr-docs', filename);
export const nurionPage = 'https://nurion.example/fair/rfp';
const requirement = '행사 운영 계획서';

export async function runNurionScene(
  root: string, effects: Partial<KrDocsEffects> = {}, event: (name: string) => void = () => {},
) {
  const policy = parseWorldPolicy();
  const limits = policy.krDocs!;
  const attachmentUrl = new URL(filename, nurionPage).href;
  let downloadedPath = '';
  const bridge = new WorldBridge({
    policy, configDir: root, home: root, surface: 'desktop', log: () => {},
    ports: {
      listTools: async () => [],
      callTool: async () => { throw Error('Unexpected tool'); },
      runLocal: async () => { throw Error('Unexpected local command'); },
      async runCli(argv) {
        if (!argv.includes('kr-docs-run') || !argv.includes(attachmentUrl)) throw Error('RFP CLI was not called');
        const result = await runKrDocs({ url: nurionPage, title: 'Nurion Fair RFP', attachmentUrl }, policy, root, {
          async download(url, dir) {
            if (url.href !== attachmentUrl) throw Error('Unexpected attachment');
            event('rfp.download');
            downloadedPath = join(dir, filename);
            await copyFile(nurionFixture, downloadedPath);
            return { path: downloadedPath, filename };
          },
          async read(path) {
            const text = await readHangulRfp(path, limits.timeoutMs, limits.maxBytes);
            event('rfp.read');
            return text;
          },
          async summarize(_prompt, markdown) {
            if (!markdown.includes(requirement)) throw Error('Source text was lost');
            event('rfp.summarize');
            return JSON.stringify({ summary: 'Nurion Fair seeks an event operator.', rows: [{ item: 'Submit an operations plan', evidence: requirement }] }, null, 2);
          },
          async write(path, csv) {
            event('rfp.sheet');
            await writeFile(path, csv);
          },
          ...effects,
        });
        return { ok: true, text: JSON.stringify({ krDocs: result }) };
      },
    },
  });
  event('rfp.page');
  const outcome = await bridge.run({ verb: 'kr-docs', ctx: { url: nurionPage, title: 'Nurion Fair RFP', attachmentUrl }, confirmed: true });
  event(outcome.status === 'waiting' ? 'rfp.handoff' : 'rfp.' + outcome.status);
  return { outcome, downloadedPath };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-KR-DOCS',
  title: 'Public RFP produces an inline checklist and sends certificate verification to the person’s browser',
  async run(ctx) {
    const { outcome } = await runNurionScene(ctx.universeRoot, {}, name => ctx.recorder.event(name, {}));
    const passed = outcome.status === 'waiting' && outcome.card.browserTarget === 'person-browser' && outcome.card.url === nurionPage
      && outcome.text.includes('Certificate or sign-in mentioned.')
      && outcome.text.includes('```csv\nChecklist item,Evidence,Source file') && outcome.text.includes(filename)
      && outcome.text.includes('"Submit an operations plan","' + requirement + '","' + filename + '"')
      && outcome.text.includes('Nurion Fair seeks an event operator.');
    return passed ? { ok: true } : { ok: false, diff: outcome.text, reason: 'missing-report-or-handoff' };
  },
}];
