// WINGRID-RUN-DOOR — one command gives a job to all Windows PCs of the office and prints one
// receipt. The event goes through the shipped CLI entry (`win office run`); only the outside
// world is made up here: a made-up Parallels carrier with three prepared members and one PC of
// the person, its answers, the guest steps' file effects, and the clock.
// A — U1/C1: the command reaches the job code with three members, one receipt file holds one
//     done row per PC, each clone is asleep again, and the whole line says 3/3.
//     C2: the person's PC is on the same carrier but not in the office journal — it gets no call.
// B — E1: one member does not wake; the others still finish and sleep, the failure keeps its row
//     and reason in the one receipt, and the command ends with an error.
// C — E2: no office is up on the carrier; the command says so in one line and ends with an error.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officePolicy, type OfficeDeps } from '../../../land-graph/win-office.js';
import type { CarrierSh, PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const uuidOf = (digit: string): string =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;

const BASE = 'win11-arm-hq';
const TASK = "Get-Content 'C:\\office\\note.txt'";

type Drive = { lines: string[]; errors: string[]; exitCode: number };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-RUN-DOOR',
  title: 'One command gives a job to all Windows PCs of the office and prints one receipt',
  async run(ctx) {
    const root = join(ctx.universeRoot, `wingrid-run-door-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const office = [uuidOf('1'), uuidOf('2'), uuidOf('3')];
    const person = uuidOf('e');
    const base = uuidOf('b');
    // The made-up carrier: three asleep office clones, one running PC of the person, one base VM.
    const states = new Map<string, string>([
      [office[0]!, 'suspended'], [office[1]!, 'suspended'], [office[2]!, 'stopped'], [person, 'running'],
    ]);
    const carrierCalls: string[] = [];
    let brokenWake: string | undefined; // B: this VM refuses to wake.
    const run: PrlRun = (args, _timeoutMs) => {
      const [verb, vm] = args;
      carrierCalls.push(args.join(' '));
      if (verb === 'status') return { status: 0, stdout: `${vm} ${states.get(vm!) ?? 'stopped'}\n` };
      if (verb === 'list' && args[1] === '-i')
        return { status: 0, stdout: `ID: {${args[2] === BASE ? base : args[2]}}\n` };
      if (verb === 'start' || verb === 'resume') {
        if (vm === brokenWake) return { status: 1, stdout: '', stderr: 'Unable to open a new session on the VM' };
        states.set(vm!, 'running');
        return { status: 0, stdout: '' };
      }
      if (verb === 'suspend') { states.set(vm!, 'suspended'); return { status: 0, stdout: '' }; }
      if (verb === 'exec') {
        const body = args[args.length - 1] ?? '';
        if (body === 'exit 0' || body.includes('New-Item')) return { status: 0, stdout: '' };
        if (body.includes('ToBase64String')) return { status: 0, stdout: Buffer.from(`${vm} hosts line`).toString('base64') };
        if (body.includes('result.txt')) return { status: 0, stdout: '' };
        return { status: 1, stdout: '', stderr: `unexpected guest body: ${body}` };
      }
      return { status: 1, stdout: '', stderr: `unexpected carrier call: ${args.join(' ')}` };
    };
    const shCalls: string[] = [];
    const sh: CarrierSh = cmd => { shCalls.push(cmd); return { status: 0, stdout: 'got\n' }; };
    const officeRoot = join(root, 'office');
    mkdirSync(officeRoot, { recursive: true });
    writeFileSync(join(officeRoot, 'local.json'), JSON.stringify({
      carrier: 'local', base: BASE,
      members: office.map((uuid, i) => ({ name: `office-${i + 1}`, phase: 'prepared', uuid })),
    }));
    const makeDeps = (dir: string): OfficeDeps => ({
      root: dir, base: BASE, baseSnapshot: 'office-ready', run,
      policy: { ...officePolicy(), min_members: 3, max_members: 5 },
      lock: () => ({ unlock() {} }), freeGb: () => 16,
      prepare: async () => {}, register: () => {},
    });
    let current = makeDeps(officeRoot);
    const hostOptions = { sh, stateRoot: join(root, 'instance') };
    const drive = async (): Promise<Drive> => {
      const program = new Command().exitOverride();
      registerWinOfficeCommands(program, async () => current, undefined, undefined, undefined, hostOptions);
      const before = process.exitCode;
      const lines: string[] = [], errors: string[] = [];
      const log = console.log, errorOut = console.error;
      console.log = (...values: unknown[]) => { lines.push(values.map(String).join(' ')); };
      console.error = (...values: unknown[]) => { errors.push(values.map(String).join(' ')); };
      let threw = false, exitCode = 0;
      try {
        await program.parseAsync(['win', 'office', 'run', '--carrier', 'local', TASK], { from: 'user' });
      } catch (error) { threw = true; errors.push(error instanceof Error ? error.message : String(error)); }
      finally {
        console.log = log; console.error = errorOut;
        exitCode = Number(process.exitCode ?? 0) || (threw ? 1 : 0);
        process.exitCode = before ?? 0; // Bun keeps the last code when assigned undefined.
      }
      return { lines, errors, exitCode };
    };
    const runsDir = join(officeRoot, 'runs');
    const readOneReceipt = () => {
      const names = existsSync(runsDir) ? readdirSync(runsDir) : [];
      if (names.length !== 1) return null;
      return JSON.parse(readFileSync(join(runsDir, names[0]!), 'utf8')) as {
        receipt?: { status?: string; success?: string[] }; card?: string;
      };
    };
    try {
      // A — one command, three prepared members, one receipt with three done rows.
      const first = await drive();
      if (first.exitCode !== 0)
        return simWorldFailure(`expected the happy path to finish with no error; observed exit ${first.exitCode} (lines: ${first.lines.join(' | ')}; errors: ${first.errors.join(' | ')})`, 'one command must finish with no error');
      for (const uuid of office)
        if (!first.lines.some(line => line.startsWith(`${uuid}: done`)))
          return simWorldFailure(`expected one done line for each of the three office PCs; observed ${JSON.stringify(first.lines)}`, 'the receipt carries one row per PC');
      if (!first.lines.at(-1)!.includes('3/3 PCs completed'))
        return simWorldFailure(`expected the whole line to say 3/3 PCs completed; observed ${JSON.stringify(first.lines)}`, 'one line for the whole');
      const firstReceipt = readOneReceipt();
      if (!firstReceipt || firstReceipt.receipt?.status !== 'done' || firstReceipt.receipt.success?.length !== 3)
        return simWorldFailure(`expected exactly one receipt file with a done status and three successes; observed ${JSON.stringify(firstReceipt)}`, 'one receipt per run');
      if (!firstReceipt.card?.includes('Result files collected: 3 of 3'))
        return simWorldFailure(`expected the receipt card to carry the collected result files; observed ${JSON.stringify(firstReceipt.card)}`, 'the receipt card');
      for (const uuid of office)
        if (states.get(uuid) !== 'suspended')
          return simWorldFailure(`expected every clone asleep again; observed ${uuid} ${states.get(uuid)}`, 'each clone is asleep again');
      // A/C2 — the person's PC is on the same carrier but not in the journal: it gets no call.
      const personCalls = carrierCalls.filter(call => call.includes(person));
      if (personCalls.length) return simWorldFailure(`expected no carrier call for the person's PC ${person}; observed ${JSON.stringify(personCalls)}`, 'only members the office journal owns are reached');
      if (states.get(person) !== 'running')
        return simWorldFailure(`expected the person's PC untouched; observed ${states.get(person)}`, "the person's PC");
      // B — one member does not wake; the others still finish, the failure keeps its row and reason.
      brokenWake = office[2]!;
      states.set(office[2]!, 'stopped');
      const second = await drive();
      if (second.exitCode !== 1)
        return simWorldFailure(`expected exit 1 when one member does not wake; observed ${second.exitCode} (lines: ${second.lines.join(' | ')})`, 'a PC that did not finish ends the command with an error');
      if (!second.lines.some(line => line.includes('Attention') && line.includes(office[2]!) && line.includes('Could not wake guest')))
        return simWorldFailure(`expected the whole line to name ${office[2]} with the wake failure; observed ${JSON.stringify(second.lines)}`, 'the failure row keeps its reason');
      for (const uuid of [office[0]!, office[1]!])
        if (!second.lines.some(line => line.startsWith(`${uuid}: done`)) || states.get(uuid) !== 'suspended')
          return simWorldFailure(`expected the two waking members to finish and sleep; observed ${uuid} ${states.get(uuid)} lines ${JSON.stringify(second.lines)}`, 'the other members still finish');
      if (existsSync(runsDir) && readdirSync(runsDir).length !== 2)
        return simWorldFailure(`expected one receipt per run (2 after the failed run); observed ${readdirSync(runsDir).join(', ')}`, 'one receipt per run');
      if (carrierCalls.some(call => call.includes(person)))
        return simWorldFailure(`expected the person's PC to stay untouched during the failed run; observed a call`, 'only members the office journal owns are reached');
      // C — no office is up on the carrier.
      brokenWake = undefined;
      current = makeDeps(join(root, 'empty-office'));
      const third = await drive();
      if (third.exitCode !== 1)
        return simWorldFailure(`expected exit 1 with no office up; observed ${third.exitCode} (lines: ${third.lines.join(' | ')}; errors: ${third.errors.join(' | ')})`, 'no office is up');
      if (!third.lines.some(line => line.includes('Office ledger could not be read')))
        return simWorldFailure(`expected the whole line to name the unreadable office ledger; observed ${JSON.stringify(third.lines)}`, 'no office is up says so');
      ctx.recorder.event('simkit.metric', { pcs: office.length, done: office.length, receipts: 2 });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
