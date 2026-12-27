// EVERY-ASIDE-ABILITY-HAS-OURS-REST-C1 — Every ability of the list has a row, and a row without a green scene is never shown as yes.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import {
  evaluateAsideAbilityTable,
  loadAsideAbilityPolicy,
  readSceneExpectStatus,
} from '../../../browser-world/aside-ability-table.js';
import { registerBrowserWorkerCommands } from '../../../cli/browser-worker-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const DELIVERED_MAIN_SPECS = [
  {
    id: 'user-signin-session',
    aside: 'User signed-in browser session',
    ours: 'Per-site session import & isolated profile box',
    command: 'browser import_session',
    scene: 'browser/BROWSER-SAVED-SIGNIN-ASKS-IN-THE-CHAT',
  },
  {
    id: 'agent-workspace-isolation',
    aside: 'Per-session agent workspace isolation',
    ours: 'Separate human and agent tabs with space isolation',
    command: 'browser open',
    scene: 'browser/BROWSER-AGENT-PROFILE-ISOLATION-DEFAULT',
  },
  {
    id: 'live-view-handoff',
    aside: 'Live view and person handoff / takeover',
    ours: 'BrowserPane Take over / Done and automatic wall handoff',
    command: 'browser handoff',
    scene: 'browser/BROWSER-SIGN-IN-IS-THE-PERSONS-TURN',
  },
  {
    id: 'secrets-vault',
    aside: 'Vault secret injection without exposing values',
    ours: 'capture_secret and fill_credential in isolated world',
    command: 'browser capture_secret',
    scene: 'browser/BROWSER-CAPTURE-SECRET-MASK',
  },
  {
    id: 'task-memory',
    aside: 'Visit memory per task',
    ours: 'Local task-labelled site recall',
    command: 'browser recall',
    scene: 'browser/BROWSER-BOOKMARK-HISTORY-MEMORY',
  },
  {
    id: 'remote-host',
    aside: 'Remote host execution (--host)',
    ours: 'Fleet parallel browser workers across registered hosts',
    command: 'work browser fleet',
    scene: 'browser/BROWSER-OFFICE-REMOTE-WIN-DOOR',
  },
  {
    id: 'developer-surface',
    aside: 'CLI, MCP, and scriptable REPL',
    ours: 'browser run / steps CLI and MCP tools',
    command: 'browser run',
    scene: 'browser/BROWSER-RUN-SCRIPT-ONE-SHOT',
  },
  {
    id: 'extensions',
    aside: 'Chrome extension support',
    ours: 'Extension allow/block policy and companion bridge',
    command: 'work browser companion',
    scene: 'browser/BROWSER-EXT-ALLOW-BLOCK-LIST',
  },
  {
    id: 'download-upload',
    aside: 'File download and upload',
    ours: 'Consent-gated file upload and tracked downloads',
    command: 'browser upload',
    scene: 'browser/BROWSER-FILES-IN-AND-OUT',
  },
  {
    id: 'multi-tab',
    aside: 'Multi-tab orchestration',
    ours: 'Multi-tab agent orchestration and comparison',
    command: 'browser tabs',
    scene: 'browser/BROWSER-MULTI-TAB-ORCHESTRATE',
  },
] as const;

async function runAsideParityCli(repoRootOverride?: string): Promise<{ output: string; browserCmdNames: string[] }> {
  const program = new Command();
  const work = program.command('work');
  registerBrowserWorkerCommands(work);
  const browserCmd = work.commands.find((c) => c.name() === 'browser');
  const browserCmdNames = browserCmd ? browserCmd.commands.map((c) => c.name()) : [];
  const origLog = console.log;
  const prevRepoRoot = process.env.ELANOUS_REPO_ROOT;
  const captured: string[] = [];
  console.log = (...args: unknown[]) => {
    captured.push(args.map((a) => String(a)).join(' '));
  };
  if (repoRootOverride !== undefined) process.env.ELANOUS_REPO_ROOT = repoRootOverride;
  try {
    await program.parseAsync(['node', 'eln', 'work', 'browser', 'aside-parity'], { from: 'node' });
  } finally {
    console.log = origLog;
    if (repoRootOverride !== undefined) {
      if (prevRepoRoot === undefined) delete process.env.ELANOUS_REPO_ROOT;
      else process.env.ELANOUS_REPO_ROOT = prevRepoRoot;
    }
  }
  return { output: captured.join('\n'), browserCmdNames };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'EVERY-ASIDE-ABILITY-HAS-OURS-REST-C1',
    title: 'Every ability of the list has a row, and a row without a green scene is never shown as yes',
    async run(ctx) {
      const root = join(ctx.universeRoot, `aside-ability-c1-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      try {
        const policy = loadAsideAbilityPolicy();
        const rows = evaluateAsideAbilityTable({ policy });
        const { output: cliTable, browserCmdNames } = await runAsideParityCli();

        // C1: Every ability in the canonical list has a corresponding row, and every row without a green scene is never shown as yes.
        assert.equal(rows.length === policy.abilities.length && policy.abilities.every((a, i) => rows[i]?.id === a.id && cliTable.includes(`| ${a.id} |`) && (readSceneExpectStatus(rows[i]!.scene).green ? true : rows[i]!.demonstrated === 'no' && (cliTable.split('\n').find((l) => l.startsWith(`| ${a.id} |`)) ?? '').endsWith('| no |'))), true, 'every ability in the list has a row and every row without a green scene is never shown as yes');

        // E1: Delivered abilities preserve their full row contents, green scenes, and existing browser CLI subcommands.
        assert.equal(DELIVERED_MAIN_SPECS.every((spec) => { const row = rows.find((r) => r.id === spec.id); return Boolean(row && row.aside === spec.aside && row.ours === spec.ours && row.command === spec.command && row.scene === spec.scene && row.demonstrated === 'yes' && readSceneExpectStatus(row.scene).green); }) && ['run', 'fleet', 'providers', 'friction', 'companion', 'world'].every((cmd) => browserCmdNames.includes(cmd)), true, 'every delivered ability preserves its full row contents, green scene, and existing browser CLI subcommands');

        // U1: Synthetic policy + expect files driven through the real CLI entry point (`work browser aside-parity`).
        const synthExpectRoot = join(root, 'src', 'ux-sim', 'worlds', 'expect');
        mkdirSync(join(synthExpectRoot, 'browser'), { recursive: true });
        writeFileSync(
          join(synthExpectRoot, 'browser', 'SYNTH-GREEN.json'),
          JSON.stringify({ schema: 1, entries: { 'browser/SYNTH-GREEN': { expect: 'green', reason: 'ok' } } }),
        );
        writeFileSync(
          join(synthExpectRoot, 'browser', 'SYNTH-XFAIL.json'),
          JSON.stringify({ schema: 1, entries: { 'browser/SYNTH-XFAIL': { expect: 'xfail', reason: 'pending' } } }),
        );
        writeFileSync(
          join(synthExpectRoot, 'browser', 'SYNTH-RED.json'),
          JSON.stringify({ schema: 1, entries: { 'browser/SYNTH-RED': { expect: 'red', reason: 'broken' } } }),
        );
        writeFileSync(join(synthExpectRoot, 'browser', 'SYNTH-BROKEN.json'), '{not-valid-json');

        const synthPolicyDir = join(root, 'graphs', 'policies');
        mkdirSync(synthPolicyDir, { recursive: true });
        writeFileSync(
          join(synthPolicyDir, 'aside-ability-parity.yaml'),
          [
            'version: 1',
            'abilities:',
            '  - id: green-row',
            '    aside: "Green ability"',
            '    ours: "Ours green"',
            '    command: "browser open"',
            '    scene: "browser/SYNTH-GREEN"',
            '  - id: null-scene',
            '    aside: "Null scene ability"',
            '    ours: "Ours pending"',
            '    command: "browser open"',
            '    scene: null',
            '  - id: missing-expect',
            '    aside: "Missing expect ability"',
            '    ours: "Ours missing"',
            '    command: "browser open"',
            '    scene: "browser/SYNTH-MISSING"',
            '  - id: xfail-scene',
            '    aside: "Xfail scene ability"',
            '    ours: "Ours xfail"',
            '    command: "browser open"',
            '    scene: "browser/SYNTH-XFAIL"',
            '  - id: red-scene',
            '    aside: "Red scene ability"',
            '    ours: "Ours red"',
            '    command: "browser open"',
            '    scene: "browser/SYNTH-RED"',
            '  - id: broken-json',
            '    aside: "Broken json ability"',
            '    ours: "Ours broken"',
            '    command: "browser open"',
            '    scene: "browser/SYNTH-BROKEN"',
            '  - id: no-command',
            '    aside: "No command ability"',
            '    ours: "Ours unimplemented"',
            '    command: null',
            '    scene: "browser/SYNTH-GREEN"',
          ].join('\n'),
        );

        const { output: synthCliTable } = await runAsideParityCli(root);
        assert.deepEqual(['green-row', 'null-scene', 'missing-expect', 'xfail-scene', 'red-scene', 'broken-json', 'no-command'].map((id) => [id, (synthCliTable.split('\n').find((l) => l.startsWith(`| ${id} |`)) ?? '').split('|').at(-2)?.trim()]), [['green-row', 'yes'], ['null-scene', 'no'], ['missing-expect', 'no'], ['xfail-scene', 'no'], ['red-scene', 'no'], ['broken-json', 'no'], ['no-command', 'no']], 'synthetic policy through real CLI entry point gives every ability a row and never marks non-green or unimplemented rows as yes');

        ctx.recorder.event('every-aside-ability.checked', {
          total: rows.length,
          yesCount: rows.filter((r) => r.demonstrated === 'yes').length,
          noCount: rows.filter((r) => r.demonstrated === 'no').length,
        });
        return { ok: true };
      } catch (err) {
        return simWorldFailure(err instanceof Error ? err.message : String(err));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
