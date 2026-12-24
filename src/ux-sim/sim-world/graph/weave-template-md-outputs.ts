import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parse } from 'yaml';
import { installMdOutputsTemplate } from '../../../graph-v2/author/scenarios.js';
import { createMdOutputsRegistry } from '../../../graph-runner/capability-providers/md-outputs.js';
import { decideGraphApproval, runGraph } from '../../../graph-runner/runner.js';
import type { GraphRunState } from '../../../graph-runner/runner-types.js';
import { assertInstalledGraphProvider } from '../../../plugins/install/plugin-install.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

function nodeState(state: GraphRunState, nodeId: string) {
  return state.nodes.find(entry => entry.nodeId === nodeId);
}

function output(state: GraphRunState, node: string) {
  const value = nodeState(state, node)?.output;
  return (typeof value === 'string' ? JSON.parse(value) : value) as {
    result?: { pdf?: string; web?: string; url?: string }; error?: string;
  } | undefined;
}

async function inspectPdf(pdf: Buffer, url: string) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(pdf), fontExtraProperties: true });
  try {
    const page = await (await task.promise).getPage(2);
    await page.getOperatorList(); // Load the embedded fonts referenced by text runs.
    const runs: { text: string; font: string; mono: boolean; y: number }[] = [];
    for (const item of (await page.getTextContent()).items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const font = page.commonObjs.get(item.fontName);
      const y = item.transform[5];
      const last = runs.at(-1);
      if (last && last.font === font.name && last.y === y) last.text += ' ' + item.str.trim();
      else runs.push({ text: item.str.trim(), font: font.name, mono: font.isMonospace, y });
    }
    const text = runs.map(run => run.text).join(' ');
    const code = runs.find(run => run.text === '#let sample = 42');
    const next = runs.find(run => run.text === 'print(sample)');
    return {
      text: text.includes('Plain Markdown body Guide') && !text.includes('```') && !text.includes(url),
      bold: runs.some(run => run.text === 'Markdown body' && /bold/i.test(run.font)),
      link: (await page.getAnnotations()).some(annotation => annotation.subtype === 'Link' && annotation.url === url),
      block: !!code?.mono && !!next?.mono && code.y > next.y,
    };
  } finally {
    await task.destroy();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-TEMPLATE-MD-OUTPUTS',
  title: 'Install S16, render PDF and web, publish only after a person approves, or wait for a person',
  engines: ['graph'],
  async run(ctx) {
    const root = ctx.universeRoot;
    const { graphPath, checks } = await installMdOutputsTemplate(root);
    let installed: ReturnType<typeof assertInstalledGraphProvider>;
    try { installed = assertInstalledGraphProvider(graphPath, dirname(dirname(graphPath)), root); }
    catch (error) {
      const failure = `C1 the template was put into an empty workspace: expected installed, observed ${JSON.stringify(String(error))}`;
      return { ok: false, reason: failure, diff: failure };
    }
    const receipt = await readFile(new URL('./weave-template-md-outputs.fixture.yaml', import.meta.url), 'utf8');
    const { url } = parse(receipt) as { url: string };
    const input = { title: `Cover ${ctx.seed}`, markdown: [
      `# Original ${ctx.seed}`, '', `Plain **Markdown body** [Guide](${url})`, '',
      '```', '#let sample = 42', 'print(sample)', '```',
    ].join('\n') };
    const uploads: Buffer[] = [];
    const uploader = createMdOutputsRegistry(root, async web => {
      uploads.push(Buffer.from(web));
      return { url };
    });
    // app-publish is an external effect (main's lintWeaveHumanDoors): every run parks at approve-publish before anything is published.
    const decided = async (runId: string, decision: 'approved' | 'rejected', capabilityProviders: ReturnType<typeof createMdOutputsRegistry>, parked?: GraphRunState) => {
      const first = parked ?? await runGraph(graphPath, { runId, quiet: true, input, deps: { root, log: () => {}, capabilityProviders } });
      const pending = { status: first.status, node: first.pending?.nodeId, uploads: uploads.length };
      if (first.status !== 'awaiting-approval') return { pending, state: first };
      decideGraphApproval(first.graphId, first.runId, decision, 'simulated-owner', root);
      return { pending, state: await runGraph(graphPath, { resumeRunId: first.runId, quiet: true, input, deps: { root, log: () => {}, capabilityProviders } }) };
    };
    const approved = await decided(`md-approved-${ctx.seed}`, 'approved', uploader);
    const published = approved.state;
    const declined = await decided(`md-declined-${ctx.seed}`, 'rejected', uploader);
    const stopped = await simCli(['graph', 'run', graphPath, '--json', '--input', JSON.stringify(input)], {
      allowPaths: [['graph', 'run']], stateRoot: root,
    });
    if (stopped.exitCode !== 0) {
      const rendered = output(published, 'render')?.result;
      const seen = [!!rendered?.pdf, !!rendered?.web];
      const failures: string[] = [];
      if (!seen[0] || !seen[1]) failures.push(`U1 kinds of output made from the sample text: expected 2, observed ${seen.filter(Boolean).length}`);
      if (!seen[0]) failures.push('C1 a PDF file written: expected true, observed false');
      if (!seen[1]) failures.push('C1 a web page written: expected true, observed false');
      failures.push(`whole result: expected CLI exit 0, observed ${stopped.exitCode} ${JSON.stringify(stopped.stderr)}`);
      return { ok: false, reason: failures[0], diff: failures.join('. ') };
    }
    const parked = JSON.parse(stopped.stdout) as GraphRunState;
    // approved, but no publisher is configured on this host → the publish refusal waits for a person
    const unprovided = await decided(parked.runId, 'approved', createMdOutputsRegistry(root), parked);
    const missing = unprovided.state;
    const artifacts = async (state: GraphRunState) => {
      const value = output(state, 'render')?.result;
      const [pdf, web] = await Promise.all([
        value?.pdf ? readFile(value.pdf).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; }) : undefined,
        value?.web ? readFile(value.web).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; }) : undefined,
      ]);
      const body = web?.toString();
      return { pdf: pdf?.subarray(0, 5).toString() === '%PDF-' && await inspectPdf(pdf, url),
        web: !!body?.includes('<strong>Markdown body</strong>') && body.includes(`<h1>${input.title}</h1>`)
          && body.includes(`<h1>Original ${ctx.seed}</h1>`),
        uploaded: !!web && uploads.length === 1 && uploads[0]!.equals(web) };
    };
    const successfulFiles = await artifacts(published);
    const stoppedFiles = await artifacts(missing);
    const actual = {
      installed: installed.ok,
      parked: { approved: approved.pending, declined: declined.pending, cli: unprovided.pending },
      declined: { status: declined.state.status, path: declined.state.path, uploads: uploads.length },
      checks: Object.values(checks).filter(check => check.pass).length,
      success: { status: published.status, path: published.path, ...successfulFiles, url: output(published, 'publish')?.result?.url },
      stopped: { status: missing.status, path: missing.path, pdf: stoppedFiles.pdf, web: stoppedFiles.web,
        refusal: nodeState(missing, 'publish')?.error },
    };
    const rendered = { text: true, bold: true, link: true, block: true };
    const expected = {
      installed: true,
      parked: { approved: { status: 'awaiting-approval', node: 'approve-publish', uploads: 0 },
        declined: { status: 'awaiting-approval', node: 'approve-publish', uploads: 1 },
        cli: { status: 'awaiting-approval', node: 'approve-publish', uploads: 1 } },
      declined: { status: 'done', path: ['render', 'approve-publish', 'done'], uploads: 1 },
      checks: 5,
      success: { status: 'done', path: ['render', 'approve-publish', 'publish', 'done'], pdf: rendered, web: true, uploaded: true, url },
      stopped: { status: 'awaiting-approval', path: ['render', 'approve-publish', 'publish', 'publisher-needed'], pdf: rendered, web: true, refusal: 'unprovided' },
    };
    ctx.recorder.event('graph.md-outputs', { actual, expected });
    const failures: string[] = [];
    const equal = (part: string, want: unknown, got: unknown) => {
      if (JSON.stringify(want) !== JSON.stringify(got))
        failures.push(`${part}: expected ${JSON.stringify(want)}, observed ${JSON.stringify(got)}`);
    };
    equal('C1 graph file found after the template was put in', expected.installed, actual.installed);
    equal('C1 the PDF file in the run output', expected.success.pdf, actual.success.pdf);
    equal('C1 a web page in the run output', expected.success.web, actual.success.web);
    equal('U1 kinds of output made from the sample text', 2, Number(!!actual.success.pdf) + Number(actual.success.web));
    equal('U1 files the fake provider received', expected.success.uploaded, actual.success.uploaded);
    equal('U1 address the fake provider gave back', expected.success.url, actual.success.url);
    equal('whole result', [expected.success.uploaded, expected.success.url], [actual.success.uploaded, actual.success.url]);
    equal('C1 address after the upload', expected.success.url, actual.success.url);
    equal('whole result', expected, actual);
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('. ') } : { ok: true };
  },
}];
