import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runAction } from '../../../win-actions/run.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import { withFakeModelScene, type FakeModelScene } from '../../fake-llm.js';
import type { SimWorldScenario } from '../types.js';

// A self-contained PDF, with or without a text object, so the real PDF extractor is exercised.
export function pdf(text: string): Buffer {
  const stream = text ? `BT /F1 18 Tf 25 150 Td (${text}) Tj ET\n` : '';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1000 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
  ];
  const chunks = [Buffer.from('%PDF-1.4\n')], offsets = [0];
  for (const [i, body] of objects.entries()) {
    offsets.push(Buffer.concat(chunks).length);
    chunks.push(Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`));
  }
  const xref = Buffer.concat(chunks).length;
  chunks.push(Buffer.from(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`));
  for (const offset of offsets.slice(1)) chunks.push(Buffer.from(`${String(offset).padStart(10, '0')} 00000 n \n`));
  chunks.push(Buffer.from(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return Buffer.concat(chunks);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCANS-GET-THEIR-NAMES', title: 'PDF scans are inspected for text before naming',
  async run(ctx) {
    const home = realpathSync(mkdtempSync(join(ctx.universeRoot, 'scans-'))), folder = join(home, 'Bills');
    mkdirSync(folder);
    const oldHome = process.env.HOME, oldProfile = process.env.USERPROFILE;
    const oldDir = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
    process.env.HOME = process.env.USERPROFILE = home;
    setElanousConfigDir(join(home, 'state'));
    try {
      for (let i = 0; i < 10; i++) writeFileSync(join(folder, `bill-${i}.pdf`), pdf('2026-11-01 2026-12-03 Acme invoice 30'));
      writeFileSync(join(folder, 'scan.pdf'), pdf(''));
      writeFileSync(join(folder, 'broken.pdf'), 'not a PDF');
      const brain: FakeModelScene = { ordinaryTool: '', toolFree: true, requests: [], steps: [{ type: 'text', delta: '{"date":"2026-12-03","sender":"Acme","kind":"invoice","amount":"300"}' }] };
      const run = () => withFakeModelScene(brain, () => runAction('files.name-plan', { path: folder }, { root: process.cwd(), log: () => {} }));
      let question: string[] = [];
      setShellApprover(async request => { question = request.command; return 'deny-once'; });
      const denied = await run();
      if (denied.ok || brain.requests.length || !question.includes(folder) || !question.includes('12 PDF files')) return { ok: false, diff: `expected refusal before model with folder and 12 PDFs; observed ${JSON.stringify({ denied, question, calls: brain.requests.length })}` };
      setShellApprover(async request => { question = request.command; return 'allow-once'; });
      const answer = await run();
      const result = answer.result as { root: string; count: number; files: Array<{ old: string; new?: string; status: string; verified?: unknown; omitted?: unknown }> };
      const bills = result.files.filter(f => f.old.startsWith('bill-'));
      if (!answer.ok || result.root !== folder || result.count !== 12 || bills.length !== 10 || bills.some(f => f.new !== '2026-12-03_Acme_invoice.pdf' || JSON.stringify(f.omitted) !== '["amount"]' || JSON.stringify(f.verified) !== '{"date":{"value":"2026-12-03","source":"2026-12-03"},"sender":{"value":"Acme","source":"Acme"},"kind":{"value":"invoice","source":"invoice"}}')) return { ok: false, diff: `expected ten verified names omitting the wrong 300, with the second date's words; observed ${JSON.stringify(result)}` };
      if (bills.some(f => (f as { dateContext?: string }).dateContext !== '2026-11-01 2026-12-03 Acme invoice 30')) return { ok: false, diff: `expected the selected second date with its surrounding document words; observed ${JSON.stringify(bills)}` };
      if (result.files.find(f => f.old === 'scan.pdf')?.status !== 'no text' || result.files.find(f => f.old === 'broken.pdf')?.status !== 'could not be read' || brain.requests.length !== 10) return { ok: false, diff: `expected no text, read failure and ten model calls; observed ${JSON.stringify({ files: result.files, calls: brain.requests.length })}` };
      if (brain.requests.some(request => !JSON.stringify(request.messages).includes('2026-11-01 2026-12-03 Acme invoice 30'))) return { ok: false, diff: 'expected the document text, including both dates, sent to the model' };
      brain.steps = [{ type: 'text', delta: '{"date":"2026-11-01","sender":"Other","kind":"invoice","amount":"30"}' }];
      const alternate = await run();
      const alternateFiles = (alternate.result as typeof result).files.filter(f => f.old.startsWith('bill-'));
      if (!alternate.ok || alternateFiles.some(f => f.new !== '2026-11-01_invoice_30.pdf' || JSON.stringify(f.omitted) !== '["sender"]')) return { ok: false, diff: `expected verified first date and amount, with unsupported sender omitted; observed ${JSON.stringify(alternateFiles)}` };
      brain.steps = [{ type: 'text', delta: 'unknown' }];
      const failed = await run();
      const failedFiles = (failed.result as typeof result).files.filter(f => f.old.startsWith('bill-'));
      if (failedFiles.some(f => f.status !== 'model failed' || f.new !== undefined)) return { ok: false, diff: `expected malformed model answer to fail without a name; observed ${JSON.stringify(failedFiles)}` };
      const names = readdirSync(folder).sort();
      if (names.length !== 12 || !names.includes('bill-0.pdf') || !names.includes('bill-9.pdf') || !names.includes('scan.pdf')) return { ok: false, diff: `expected original files unchanged; observed ${JSON.stringify(names)}` };
      ctx.recorder.event('files.name.inspect', { count: result.count });
      return { ok: true };
    } catch (error) { return { ok: false, diff: `expected PDF inspection through the shipped action; observed ${String(error)}` }; }
    finally {
      setShellApprover(null);
      if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
      if (oldProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldProfile;
      if (oldDir) setElanousConfigDir(oldDir, oldSource); else resetElanousConfigDir();
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
