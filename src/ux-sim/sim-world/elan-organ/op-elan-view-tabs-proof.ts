// OP-ELAN-VIEW-2: exercise the shipped els command + federation + tab entry points with fake devices.
// Run: bun src/ux-sim/sim-world/elan-organ/op-elan-view-tabs-proof.ts
import { strict as assert } from 'node:assert';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mock } from 'bun:test';
import { Command } from 'commander';
import { collectOrganView, loadOrganViewPolicy, organElsRows, organViewTarget } from '../../../loop-agent/v3/organ-view.js';
import { isOrganTabRow } from '../../../els/loop-agents.js';
import { coordinatorFirst, type SpaceTabRow } from '../../../els/space-tabs-view.js';

const root = resolve(import.meta.dir, '../../../..');
const now = new Date('2026-12-09T03:20:00.000Z');
const legacyTitle = '★ OP 엘란(기관)';
const viewCommand = ['bun', join(root, 'bin/elanous.mjs'), 'loop', 'view', 'op-organ'];

/** The devices are a missing-ledger state root and a fake federation owner, never the live els socket. */
export async function probeOpElanViewTabs(): Promise<void> {
  const repo = mkdtempSync(join(tmpdir(), 'op-organ-repo-'));
  const state = mkdtempSync(join(tmpdir(), 'op-organ-state-'));
  const originalState = process.env.ELANOUS_STATE_DIR;
  const originalExit = process.exitCode;
  const originalWrite = process.stdout.write;
  const originalProcessExit = process.exit;
  try {
    process.env.ELANOUS_STATE_DIR = state;
    mkdirSync(join(repo, 'graphs/loop-agents/_organs/op'), { recursive: true });
    copyFileSync(join(root, 'graphs/loop-agents/_organs/op/organ.yaml'), join(repo, 'graphs/loop-agents/_organs/op/organ.yaml'));
    for (const agent of ['steward-mail', 'bottleneck-doctor', 'fed-auditor', 'run-doctor']) {
      mkdirSync(join(repo, 'graphs/loop-agents', agent), { recursive: true });
      writeFileSync(join(repo, 'graphs/loop-agents', agent, 'agent.yaml'), 'id: fixture\n');
    }
    // No COS intake, doctor observation/state, landing audit or tick ledger: unknown must not become 0.
    mkdirSync(join(state, 'loop-agents/steward-mail'), { recursive: true });
    writeFileSync(join(state, 'loop-agents/steward-mail/last-tick.json'), JSON.stringify({ at: now.toISOString() }));
    const op = loadOrganViewPolicy().find(d => d.id === 'op');
    assert.ok(op, 'shipped OP policy must be present');
    const snapshot = collectOrganView({ repo, stateRoot: state, now, decl: op, git: () => null });
    assert.equal(snapshot.state, 'alive');
    assert.ok(snapshot.kpis.some(k => k.line.includes('?') && k.ok === null), 'missing ledgers stay unknown');
    assert.ok(snapshot.members.some(m => m.state === 'unlanded'), 'missing trigger stays unlanded');

    const listing = { workspaces: [{ id: 'w-op', name: 'OP' }], panes: [
      { workspace: 'OP', tab: 't-organ', address: 'fake:w-op/t-organ/p-organ', title: legacyTitle, command: viewCommand, state: 'idle' },
      { workspace: 'OP', tab: 't-master', address: 'fake:w-op/t-master/p-master', title: 'OP', state: 'idle' },
    ] };
    const rows = organElsRows({ repo, stateRoot: state, now, decls: [op], listing });
    assert.equal(rows[0]?.viewTab, 'fake:w-op/t-organ/p-organ');
    assert.equal(rows[0]?.kind, 'organ');
    assert.equal(rows[0]?.target, organViewTarget(op));
    assert.equal(rows[0]?.workspace, 'OP');
    assert.ok(isOrganTabRow(listing.panes[0]));
    assert.ok(isOrganTabRow({ title: legacyTitle }), `literal ${legacyTitle} must be recognized as an old organ tab`);
    assert.ok(!isOrganTabRow(listing.panes[1]), 'master OP must not be mistaken for organ OP');
    const tabs = listing.panes.map(p => ({ row: { pane: p.address, title: p.title, workspace: 'OP', wsId: 'w-op', state: 'idle', command: p.command } as SpaceTabRow }));
    assert.equal(coordinatorFirst(tabs, 'OP')[0]?.row.pane, listing.panes[0]?.address);

    // Import the actual CLI *after* substituting only the federation's device boundary.
    // The command handlers, their row merge and the organ tab's kept-pane branch remain real.
    const fedModule = await import('../../../els/federation-client.js');
    let lists = 0;
    mock.module('../../../els/federation-client.js', () => ({ ...fedModule,
      federation: () => ({ list: async () => { lists++; return { exitCode: 0, message: JSON.stringify(listing) }; } }),
      federationListing: async () => { lists++; return listing; },
      loopRowsForListing: async (deviceListing: typeof listing) => ({ loops: [], organs: organElsRows({ repo, stateRoot: state, now, decls: [op], listing: deviceListing }) }),
    }));
    const { registerElsCommands } = await import('../../../cli/els-cli.js');
    const run = async (args: string[]): Promise<string> => {
      let output = '';
      process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
      process.exitCode = 0;
      // The real els CLI calls process.exit after emit; keep the scene alive to assert its output.
      process.exit = ((code?: number) => { process.exitCode = code ?? 0; }) as typeof process.exit;
      try {
        const program = new Command();
        program.name('eln');
        registerElsCommands(program);
        await program.parseAsync(args, { from: 'user' });
        assert.equal(process.exitCode ?? 0, 0, `${args.join(' ')} exited nonzero: ${output}`);
        return output;
      } finally {
        process.stdout.write = originalWrite;
        process.exit = originalProcessExit;
      }
    };
    const listed = JSON.parse(await run(['side', 'ls'])) as { organs?: typeof rows };
    assert.equal(listed.organs?.[0]?.viewTab, rows[0]?.viewTab, 'els ls must merge the federated organ row');
    const opened = await run(['side', 'loop', 'open', 'OP']);
    assert.match(opened, /already open in OP/, 'els loop open OP must keep the existing organ tab');
    assert.ok(lists >= 2, 'both command paths must consult the fake federation');
  } finally {
    process.stdout.write = originalWrite;
    process.exit = originalProcessExit;
    process.exitCode = originalExit;
    if (originalState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = originalState;
    mock.restore();
    rmSync(repo, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await probeOpElanViewTabs();
  console.log('OP-ELAN-VIEW-2 GREEN: els ls · federation · organ tab · missing-ledger fixture');
}
