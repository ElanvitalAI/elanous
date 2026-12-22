import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LLMProvider } from '../llm.js';
import type { AgentDefinition } from '../agent/types.js';
import { dispatchAgent } from '../skills/tools/agent.js';
import { liveSubagentCeiling } from './subagent-scale-out.js';
import { runSubagentCellFanout, type CellSlice, type CellFanoutPorts } from './subagent-cell-fanout.js';
import { debug } from '../debug/log.js';
import policy from '../../graphs/policies/subagent-cell-fanout.yaml';

const exec = promisify(execFile);
/** Text-only children return replacements; only this adapter writes its disposable snapshot. */
export async function runLiveSubagentCellFanout(
  input: { goal: string; files: readonly string[]; tests: readonly string[]; workdir: string },
  options: { dispatch?: typeof dispatchAgent; provider?: LLMProvider; signal?: AbortSignal; density?: () => number; observe?: (event: string) => void } = {},
) {
  let scratch = '';
  const repo = resolve(input.workdir);
  const command = async (cwd: string, program: string, args: string[]) =>
    (await exec(program, args, { cwd, signal: options.signal, maxBuffer: 16 * 1024 * 1024 })).stdout;
  const git = (cwd: string, ...args: string[]) => command(cwd, 'git', args);
  const safePath = (p: string) => !!p && !/^(?:\/|[A-Za-z]:)/.test(p) && !p.includes('\\')
    && p.split('/').every(part => !!part && part !== '.' && part !== '..' && part !== '.git');
  const maxBytes = Math.max(1024, Math.min(1024 * 1024, Number(policy.maxInputBytes) || 262144));
  const parse = (text: string) => JSON.parse(text.replace(/^\s*```(?:json)?\s*\n?/, '').replace(/\n?```\s*$/, ''));
  let snapshot = '';
  let originals: Record<string, string> = {};
  const ask = async (role: string, prompt: string, level: number = 0) => {
    const efforts: AgentDefinition['effort'][] = ['trivial', 'low', 'medium'];
    const configured = policy.efforts?.[level];
    const effort = efforts.includes(configured) ? configured : efforts[level];
    const result = await (options.dispatch ?? dispatchAgent)({ description: `Cell ${role}`, prompt, subagent_type: 'cell-fanout',
      run_in_background: false, tool_filter: { allow: [] } }, {
      awaitResult: true, provider: options.provider, signal: options.signal, cwd: scratch, hostTools: [],
      resolveAgentDef: () => ({ name: 'cell-fanout', tools: [], effort, omitInheritedContext: true,
        systemPrompt: 'Complete the assigned cell task using only the supplied immutable snapshot. Return the requested format.' }),
    });
    if (result.background || !result.output.trim()) throw new Error('Missing completed subagent result');
    return result.output;
  };
  const askJson = async (role: string, prompt: string, valid: (value: any) => boolean) => {
    for (let level = 0; level <= 2; level++) {
      try { const value = parse(await ask(role, prompt, level)); if (valid(value)) return value; }
      catch (error) { if (options.signal?.aborted || level === 2) throw error; }
      (options.observe ?? (event => debug.log('worker.cell-fanout', event)))(`failed:${role}:L${level}`);
    }
    throw new Error(`Invalid ${role} response after L2`);
  };
  const ports: CellFanoutPorts = {
    density: options.density ?? (() => liveSubagentCeiling().ceiling), observe: options.observe ?? (event => debug.log('worker.cell-fanout', event)),
    snapshot: async () => {
      if ((await git(repo, 'status', '--porcelain', '--untracked-files=normal')).trim()) throw new Error('Source tree must be clean');
      const head = (await git(repo, 'rev-parse', 'HEAD')).trim();
      if (!snapshot) {
        if (!input.tests.length || ![...input.files, ...input.tests].every(safePath)
          || input.tests.some(f => !/\.test\.[cm]?[jt]sx?$/.test(f))) throw new Error('Explicit focused test files are required');
        scratch = await mkdtemp(join(tmpdir(), 'elanous-cell-'));
        await git(repo, 'clone', '--shared', '--no-checkout', '--', repo, scratch);
        await git(scratch, 'checkout', '--detach', head);
        for (const file of new Set([...input.files, ...input.tests])) {
          const entry = await git(scratch, 'ls-tree', head, '--', file);
          if (!/^100(?:644|755) blob /.test(entry) || entry.trim().split('\n').length !== 1)
            throw new Error(`Only tracked regular files are supported: ${file}`);
        }
        originals = Object.fromEntries(await Promise.all(input.files.map(async f => [f, await readFile(join(scratch, f), 'utf8')])));
        if (Buffer.byteLength(JSON.stringify(originals)) > maxBytes) throw new Error('Snapshot exceeds input budget');
        snapshot = head;
      }
      return head;
    },
    plan: async context => await askJson('coordinator', `${input.goal}\n${JSON.stringify(context)}\n`
      + 'Return a JSON array of {id,kind,files,level:0}. Split make across at most k disjoint file groups covering every file. '
      + 'Include research and verify slices as useful; their files are read-only. Resolve listed conflicts.', Array.isArray) as CellSlice[],
    run: async (slice, context) => {
      const contents = Object.fromEntries(slice.files.map(f => [f, originals[f]]));
      const text = await ask(slice.kind, `${input.goal}\nSnapshot ${context.snapshot}\n${JSON.stringify(contents)}\nResearch: ${JSON.stringify(context.findings)}\n`
        + (slice.kind === 'make' ? 'Return ONLY a JSON object mapping each changed assigned path to its complete replacement file text.'
          : 'Analyze these files for the goal; return findings.'), context.level);
      if (slice.kind !== 'make') return { id: slice.id, snapshot, files: [], ok: true, patch: '', output: text };
      const replacements = parse(text);
      if (!replacements || Array.isArray(replacements) || typeof replacements !== 'object'
        || Object.entries(replacements).some(([f, text]) => !slice.files.includes(f) || typeof text !== 'string')
        || Buffer.byteLength(text) > maxBytes) throw new Error('Invalid replacement bundle');
      return { id: slice.id, snapshot, files: Object.keys(replacements), ok: true, patch: JSON.stringify(replacements) };
    },
    merge: async patches => {
      const replacements = new Map<string, string>();
      for (const patch of patches) for (const [file, text] of Object.entries(parse(patch.patch))) {
        if (!patch.files.includes(file) || !Object.hasOwn(originals, file) || typeof text !== 'string') throw new Error('Invalid patch path');
        if (replacements.has(file)) return { ok: false, conflicts: [file] };
        replacements.set(file, text);
      }
      await git(scratch, 'reset', '--hard', snapshot);
      for (const [file, text] of replacements) await writeFile(join(scratch, file), text);
      return { ok: true, patch: await git(scratch, 'diff', '--binary', '--no-ext-diff', snapshot, '--') };
    },
    verify: async patch => {
      const review = await askJson('verification', `${input.goal}\nReview the merged patch:\n${patch}\nReturn JSON {"ok":boolean}.`, v => typeof v?.ok === 'boolean');
      if (review?.ok !== true) return false;
      try { await symlink(join(repo, 'node_modules'), join(scratch, 'node_modules'), 'dir'); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      await command(scratch, 'bun', ['test', ...input.tests.map(f => `./${f}`)]);
      return (await git(scratch, 'diff', '--binary', '--no-ext-diff', snapshot, '--')) === patch;
    },
  };
  try { return await runSubagentCellFanout(input, ports); }
  finally { if (scratch) await rm(scratch, { recursive: true, force: true }); }
}
