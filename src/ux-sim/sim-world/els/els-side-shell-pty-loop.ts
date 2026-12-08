// Real side-shell and approval door over a synthetic PTY and input device; no panel is opened for the loop.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveSideShell, classifySideShellLine, type SideShellPorts, type SideShellRow } from '../../../els/side-shell.js';
import { loadSideShellPolicy } from '../../../els/side-shell-policy.js';
import { createControl } from '../../../els/control.js';
import { cardHitlAsk, heldLineTitle } from '../../../els/card-hitl.js';
import { approvalCardDir, FileApprovalCardStore } from '../../../hitl/store.js';
import { createAttachApp } from '../../../els/attach-app.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-SIDE-SHELL-PTY-LOOP', title: 'Side shell PTY feedback loop',
  async run(ctx) {
    const check = (condition: unknown, label: string) => { if (!condition) throw new Error(label); };
    const root = ctx.universeRoot;
    const store = new FileApprovalCardStore(approvalCardDir(root));
    const policy = { ...loadSideShellPolicy(), idleMs: 15, settleMs: 1, waitMaxMs: 2000, startWaitMs: 500 };
    const outputs = new Set<(s: string) => void>();
    const probes = new Set<(at: number) => void>();
    const writes: string[] = [], attachments: string[] = [];
    let rows: SideShellRow[] = [], screen = '% ', fg = 'shell', probedAt = 0;
    const hitl = cardHitlAsk({ store: { open: card => store.open({ ...card, pane: 'eln1' }), answerOf: id => store.answerOf(id), close: (id, by) => store.close(id, by) }, ttlMs: 5000, pollMs: 5, title: r => `Run in the side shell: ${heldLineTitle(r).replace(/^Run: /, '')}` });
    const door = createControl({ stateDir: join(root, 'els'), hitl, classify: text => classifySideShellLine(text, policy.ask), execute: async run => {
      writes.push(`${run.text}\r`); fg = 'other';
      setTimeout(() => { screen = `% ${run.text}\nREADME.md  src\n% `; for (const cb of outputs) cb(`${run.text}\r\nREADME.md  src\r\n% `); fg = 'shell'; probedAt = Date.now(); for (const cb of probes) cb(probedAt); for (const delay of [50, 150, 500]) setTimeout(() => { probedAt = Date.now(); for (const cb of probes) cb(probedAt); }, delay); }, 20);
      return { exitCode: 0, message: '' };
    } });
    const ports: SideShellPorts = {
      policy, now: Date.now, rows: () => rows,
      create: async (cwd, pair) => { rows = [{ pane: 'side1', workspace: 'els-side', title: `side-shell:${pair}`, state: 'idle', ptyId: 'h:side1', cwd, kind: 'shell' }]; setTimeout(() => { for (const cb of outputs) cb('% '); }, 5); return 'side1'; },
      door: input => door.run({ principal: { id: 'els-pane:eln1', kind: 'eln', callerPane: 'eln1' }, from: 'SideShell', action: 'do', target: { workspace: 'els-side', pane: input.pane, shell: true }, text: input.text }),
      interrupt: async () => ({ exitCode: 0, message: '' }), screen: async () => `[screen 80x24 cursor=(row 2, col 2, visible true)]\n${screen}`,
      page: async () => '[screen 80x24 scrolled-back=0]\n', onOutput: (_p, cb) => { outputs.add(cb); return { dispose: () => { outputs.delete(cb); } }; },
      onProbe: cb => { probes.add(cb); return { dispose: () => { probes.delete(cb); } }; }, foreground: () => ({ kind: fg, probedAt }),
      save: (name, body) => { const dir = join(root, 'artifacts', 'side-shell'); mkdirSync(dir, { recursive: true }); const path = join(dir, name); writeFileSync(path, body); return path; },
      attach: async (pane, paths) => { attachments.push(`@${paths.join(' ')} `); return { ok: true, pane, title: 'chat', mode: 'path', bytes: 1, runtime: 'eln', inserted: attachments[0]! }; }, redact: text => text,
    };
    const caller = { human: false, pane: 'eln1', pair: 'eln1', cwd: root }, state = new Map();
    const call = async (request: Record<string, unknown>) => JSON.parse((await serveSideShell(ports, state, { op: 'side-shell', ...request } as never, caller)).message);
    const run = await call({ action: 'run', text: 'ls' });
    check(run.ok && run.output === 'README.md  src' && writes.join('') === 'ls\r' && screen === '% ls\nREADME.md  src\n% ' && rows[0]?.title === 'side-shell:eln1', 'run and visible screen');
    const read = await call({ action: 'read' }); check(read.text === '% ls\nREADME.md  src\n%', 'read screen');
    const files = read.text.split('\n')[1].split(/\s+/);
    const capture = await call({ action: 'capture', title: 'ls summary', text: `## Files\n\n${files.map((f: string) => `- ${f}`).join('\n')}`, attach: true });
    const names = readdirSync(join(root, 'artifacts', 'side-shell'));
    check(capture.ok && names.length === 1 && readFileSync(capture.path, 'utf8').includes('## Files\n\n- README.md\n- src') && attachments.length === 1 && attachments[0] === `@${capture.path} `, 'one generated attachment');
    const pending = call({ action: 'run', text: 'rm -rf build' });
    let card; for (let i = 0; i < 200 && !card; i++) { card = store.openByPane().get('eln1'); if (!card) await Bun.sleep(5); }
    check(card?.title === 'Run in the side shell: rm -rf build', 'approval card');
    check(store.answer({ approvalId: card!.approvalId, approved: false, surface: 'desktop', by: 'desktop:sim' }).accepted, 'reject card');
    const danger = await pending;
    check(danger.code === 'rejected' && danger.reason === 'recursive rm' && writes.join('') === 'ls\r' && readdirSync(approvalCardDir(root)).filter(n => n.endsWith('.card.json')).length === 1, 'one rejected card, no write');
    // Exercise the real attach UI's locality/type gate with synthetic listings.
    for (const kind of ['codex', 'claude', 'remote']) {
      const requests: string[] = [], frames: string[] = [];
      const app = createAttachApp({ request: async r => { requests.push(r.op); return { exitCode: 0, message: r.op === 'ls' ? JSON.stringify({ workspaces: [], tabs: [], panes: [{ address: 'w1/t1/p1', workspace: 'work', pane: 'p1', title: 'chat', state: 'idle', cwd: root, kind: kind === 'remote' ? 'eln' : kind }] }) : '' }; },
        attach: () => ({ input: () => {}, resize: () => {}, scroll: () => {}, detach: () => {} }), write: t => { frames.push(t); }, size: () => ({ cols: 160, rows: 24 }), cwd: root, env: {}, setInterval: () => 0, clearInterval: () => {}, pollMs: 60000, chatCommand: ['elanous'], memory: { load: () => ({}), save: () => {} }, copy: () => {},
        ...(kind === 'remote' ? { remote: { list: async () => ({ exitCode: 0, message: JSON.stringify({ hosts: [{ name: 'sim-peer', reach: 'up' }], panes: [{ reach: 'up', host: 'sim-peer', address: 'sim-peer:w/t/r1', ws: 'w', workspace: 'w', pane: 'r1', title: 'remote chat', state: 'idle', kind: 'eln' }] }) }), read: async () => ({ exitCode: 0, message: '' }) } } : {}) });
      await app.start('p1');
      if (kind === 'remote') { await Bun.sleep(30); const y = frames.at(-1)!.split('\r\n').findIndex(l => l.includes('remote chat')) + 1; check(y > 1, 'remote row'); app.key(`\u001b[<0;5;${y}M`); app.key(`\u001b[<0;5;${y}m`); await Bun.sleep(5); }
      app.key('\u0002y'); await Bun.sleep(10);
      check(!requests.includes('side-shell') && frames.at(-1)!.includes('Attach works with eln tabs only'), `${kind} rejected`);
    }
    ctx.recorder.event('side-shell-loop', { run: 'ls', attachments: 1, rejectedCards: 1 });
    return { ok: true };
  },
}];
