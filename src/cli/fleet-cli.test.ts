import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { fleetBatchProgressLine, registerFleetCommands } from './fleet-cli.js';

test('batch capsule progress stays on one output line', () => {
  expect(fleetBatchProgressLine('[timeout] capsule:1 · wallclock-cap\nchild transcript')).toBe('  [timeout] capsule:1 · wallclock-cap');
});

test('registerFleetCommands preserves fleet subcommands, default list, and option flags', () => {
  const program = new Command();
  registerFleetCommands(program);
  const fleet = program.commands.find((command) => command.name() === 'fleet');
  expect(fleet).toBeDefined();
  expect(fleet!.description()).toBe('멀티 elanous 인스턴스 통합 뷰(READ-ONLY 연합) — 등록 인스턴스·보유 스토어 매트릭스. `logs instances` 일반화(kubectl get nodes 등가). 연합 조회는 `session list --all-instances` 등.');
  // main (921e2d7266) added union; FAIL-CLOSE-REAPS-FU-GOALS adds goals after ws; BODY-BRAIN-RECORD adds bodies.
  expect(fleet!.commands.map((command) => command.name())).toEqual(['union', 'list', 'resources', 'screen', 'run-capsule', 'hand-seat', 'check-seat', 'batch', 'bodies', 'mission-harvest', 'pool', 'ws', 'runs', 'park', 'goals']);
  const [union, list, resources, screen] = fleet!.commands, batch = fleet!.commands.find(c => c.name() === 'batch');
  expect(union!.commands.map(c => c.name())).toEqual(['compare', 'runs', 'show', 'again', 'plan', 'run', 'compose', 'measure-chunk', 'captain', 'carry', 'order', 'prove', 'receipts']);
  expect(union!.commands.find(c => c.name() === 'plan')!.options.map(o => o.flags)).toEqual(['--cell <cell>', '--goal <file>', '--slices <file>', '--hosts <list>', '--avoid <list>', '--paths <glob>', '--body <body>', '--land']);
  expect((fleet as Command & { _defaultCommandName?: string })._defaultCommandName).toBe('list');
  expect(list!.description()).toBe('등록 인스턴스 나열 — name·alive·repo·state-dir·보유 스토어(logs/sessions/tasks/memory)');
  expect(list!.options.map((option) => option.flags)).toEqual(['--json']);
  expect(resources!.options.map((option) => option.flags)).toEqual(['--cost', '--json']);
  expect(screen!.description()).toBe('등록 elanous 인스턴스의 PTY 화면 프레임을 read-only로 조회한다');
  expect(screen!.options.map((option) => option.flags)).toEqual(['--all', '--include-test', '--json']);
  expect(batch!.options.map((option) => option.flags)).toContain('--graph <path>');
  expect(batch!.options.map((option) => option.flags)).toContain('--hand-backend <id>');
});
