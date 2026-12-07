import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { runGraph } from '../graph-runner/runner.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { liveBrowserBrains, runBrowserModelStep } from '../nexus/worker-registry/browser-router-step.js';
import { downloadRfp } from './kr-docs-download.js';
import type { PageContext, WorldPolicy } from './policy.js';
import { StepLedger } from './receipts.js';
import type { ToolRun } from './bridge.js';

const exec = promisify(execFile);
const repo = resolve(import.meta.dir, '../..');
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
type ReportRow = { item: string; evidence: string };
type KrDocsResult = ToolRun & { handoff?: boolean };
export interface KrDocsEffects {
  download: typeof downloadRfp;
  read(path: string): Promise<string>;
  summarize(prompt: string, markdown: string): Promise<string>;
  write(path: string, csv: string): Promise<void>;
}

export async function readHangulRfp(path: string, timeoutMs: number, maxBuffer: number): Promise<string> {
  const script = join(repo, 'packs/hangul-docs/scripts/hangul.mjs');
  let input = path;
  if (/\.hwp$/i.test(path)) {
    input = path + 'x';
    await exec('node', [script, 'convert', path, '-o', input], { timeout: timeoutMs, maxBuffer });
  }
  const { stdout } = await exec('node', [script, 'read', input, '--tables', 'csv'], { timeout: timeoutMs, maxBuffer });
  const doc = JSON.parse(stdout);
  if (!doc.ok || typeof doc.markdown !== 'string') throw new Error('The document has no readable text.');
  const tables = (doc.tables as { index: number; csv: string }[])
    .filter(table => table.csv.trim())
    .map(table => 'Table ' + (table.index + 1) + ' (CSV)\n' + table.csv);
  const text = [doc.markdown, ...tables].filter(part => part.trim()).join('\n\n');
  if (!text) throw new Error('The document has no readable text.');
  return text;
}

export function liveKrDocsEffects(policy: WorldPolicy, configDir: string, ctx: PageContext): KrDocsEffects {
  return {
    download: downloadRfp,
    read: path => readHangulRfp(path, policy.krDocs!.timeoutMs, policy.krDocs!.maxBytes),
    async summarize(prompt, markdown) {
      const action = 'read-snapshot';
      const out = await runBrowserModelStep({
        action, goal: '', ledger: new StepLedger(configDir, policy), brains: liveBrowserBrains,
        policy: {
          ...policy,
          context: { ...policy.context, pageMaxChars: policy.krDocs!.maxDocumentChars },
          browserModelRoles: { ...policy.browserModelRoles, [action]: { ...policy.browserModelRoles[action], instruction: prompt } },
        },
        snapshot: async () => ({ ok: true, url: ctx.url, title: ctx.title, snapshot: markdown }),
      });
      if (!out.ok) throw new Error(String(out.output));
      return String(out.output);
    },
    write: (path, csv) => writeFile(path, csv, { flag: 'wx', mode: 0o600 }),
  };
}

// Keep spreadsheet formulas inert and prevent cell content from closing the chat fence.
const csvCell = (text: string): string => {
  const value = text.replace(/[\r\n]+/g, ' ').trim();
  return '"' + (/^[=+@-]/.test(value) ? "'" : '') + value.replaceAll('"', '""').replaceAll('`', 'ˋ') + '"';
};
const plain = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]()<>#|!~]/g, '\\$&');
const ok = (result?: unknown) => ({ ok: true, outcome: 'ok', result });
const failed = (error: string) => ({ ok: false, outcome: 'fail', error });

export async function runKrDocs(
  ctx: PageContext, policy: WorldPolicy, configDir: string,
  effects: KrDocsEffects = liveKrDocsEffects(policy, configDir, ctx),
): Promise<KrDocsResult> {
  const limits = policy.krDocs;
  if (!limits) return { ok: false, text: 'The Korean RFP policy is unavailable.' };
  const base = join(configDir, policy.receipts.dir, 'kr-docs');
  await mkdir(base, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(base, 'rfp-'));
  const sheet = join(dir, 'checklist.csv');
  let source = '';
  let markdown = '';
  let input = '';
  let certificateMentioned = false;
  let report = '';
  let csv = '';
  let handoff = false;
  let autopsy: string | undefined;
  const handlers: Record<string, InProcessHandler> = {
    async 'kr-docs-download-read'() {
      try {
        const page = new URL(ctx.url);
        const attachment = new URL(ctx.attachmentUrl || ctx.url, page);
        if (![page, attachment].every(url => ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password)) {
          return failed('Use a public HTTP or HTTPS RFP link.');
        }
        const downloaded = await effects.download(attachment, dir, limits);
        source = downloaded.filename;
        markdown = await effects.read(downloaded.path);
        if (!markdown.trim()) return failed('The downloaded RFP has no readable text.');
        input = markdown.slice(0, limits.maxDocumentChars);
        const texts = [normalize(markdown), normalize(ctx.page ?? '')];
        certificateMentioned = limits.certificatePhrases.some(phrase => texts.some(text => text.includes(normalize(phrase))));
        return ok({ certificateMentioned });
      } catch {
        return failed(source ? 'The downloaded RFP could not be read.' : 'The public HWP or HWPX attachment could not be downloaded.');
      }
    },
    async 'kr-docs-write-report'({ outputs }) {
      try {
        const model = outputs.summarize as { summary?: unknown; rows?: unknown };
        if (typeof model?.summary !== 'string' || !model.summary.trim() || !Array.isArray(model.rows)
          || !model.rows.length || model.rows.length > limits.maxRows) return failed('The model returned no valid checklist.');
        const rows = model.rows as ReportRow[];
        if (rows.some(row => typeof row?.item !== 'string' || !row.item.trim() || typeof row.evidence !== 'string'
          || !row.evidence.trim() || !input.includes(row.evidence))) return failed('A checklist row could not be traced to the document.');
        csv = ['Checklist item,Evidence,Source file', ...rows.map(row => [row.item, row.evidence, source].map(csvCell).join(','))].join('\n');
        const partial = input.length < markdown.length ? 'Partial: ' + input.length + ' of ' + markdown.length + ' chars read\n\n' : '';
        const certificateStatus = certificateMentioned ? 'Certificate or sign-in mentioned. Check the requirement in your browser.'
          : 'Certificate requirement unknown. Check the requirement in your browser.';
        report = partial + '### RFP summary\n\n' + plain(model.summary) + '\n\nSource file: ' + plain(source)
          + '\n\n' + certificateStatus
          + '\n\n### Submission checklist\n\n```csv\n' + csv + '\n```';
        if (JSON.stringify({ krDocs: { ok: true, text: report, handoff: true } }).length > limits.maxReportChars) {
          return failed('The checklist exceeds the report size limit.');
        }
        await effects.write(sheet, csv);
        return ok({ source, rows: rows.length });
      } catch {
        return failed('The checklist sheet could not be written.');
      }
    },
    async 'kr-docs-verify'() {
      const written = await readFile(sheet, 'utf8').catch(() => '');
      return written && written === csv && source ? ok() : failed('The checklist sheet could not be verified.');
    },
    'kr-docs-handoff'() {
      handoff = true;
      return ok({ browserTarget: 'person-browser' });
    },
    'kr-docs-autopsy'({ outputs }) {
      const broken = Object.entries(outputs).find(([, value]) => (value as { outcome?: string } | null)?.outcome === 'fail');
      const error = (broken?.[1] as { error?: string } | undefined)?.error;
      autopsy = (error || 'The RFP graph could not finish its report.') + (source ? ' The downloaded file was kept.' : '');
      return ok({ stage: broken?.[0] ?? 'graph', inputKept: Boolean(source) });
    },
  };
  const state = await runGraph(join(repo, limits.graph), {
    input: { url: ctx.url, attachmentUrl: ctx.attachmentUrl },
    quiet: true, routeGraphEvents: false,
    deps: {
      root: configDir, inProcessHandlers: handlers,
      callLLM: async prompt => {
        const answer = await effects.summarize(
          prompt + '\nMaximum checklist rows: ' + limits.maxRows + '.',
          input,
        );
        return JSON.stringify(JSON.parse(answer.trim().replace(/^\`\`\`(?:json)?\s*|\s*\`\`\`$/gi, '')));
      },
    },
  });
  return state.status === 'done' && report
    ? { ok: true, text: report, handoff }
    : { ok: false, text: autopsy ?? 'The RFP graph could not finish its report.', code: 'kr-docs-failed' };
}
