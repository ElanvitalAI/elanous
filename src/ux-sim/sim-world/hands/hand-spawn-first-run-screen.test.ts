import { expect, test } from 'bun:test';
import { runFirstRun } from './hand-spawn-first-run-screen.js';

test('agy accepts terms before sending the first prompt', async () => {
  const { result, actions } = await runFirstRun(['Terms of Service\nAccept terms to continue', '›']);
  expect(result.outcome).toBe('spawned');
  expect(result.steps).toContain('screen first-run-terms');
  expect(actions[0]).toBe('Enter');
  expect(actions.length).toBe(2);
  expect(result.launch?.split('\n').find(line => line.startsWith('exec '))).not.toContain(' -i ');
  expect(actions[1]).toContain('work next');
});

test('theme and onboarding precede the prompt', async () => {
  const { result, actions } = await runFirstRun(['Choose a theme', 'Press Enter to continue', '›']);
  expect(result.outcome).toBe('spawned');
  expect(actions.slice(0, 2)).toEqual(['Enter', 'Enter']);
  expect(result.steps).toContain('screen first-run-theme');
  expect(result.steps).toContain('screen first-run-onboarding');
});

test('optional collection is declined and an unchanging dialog is refused', async () => {
  const { result, actions } = await runFirstRun(['Help improve data collection\n❯ Yes\n  No']);
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('first-run-stuck: Help improve data collection');
  expect(actions).toEqual(['Down Enter']);
  expect(result.steps).toContain('pane closed (first-run-stuck)');
});

test('delayed reads do not resend keys into the next selection', async () => {
  const collection = 'Help improve data collection\n❯ Yes\n  No';
  const next = 'Enable paid feature?\n› Yes\n  No';
  const { result, actions } = await runFirstRun([collection], 'agy', [collection, collection, collection, next]);
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('Enable paid feature?');
  expect(actions).toEqual(['Down Enter']);
});

test('selection movement is not a new dialog', async () => {
  const yes = 'Help improve data collection\n❯ Yes\n  No';
  const no = 'Help improve data collection\n  Yes\n❯ No';
  const { result, actions } = await runFirstRun([yes], 'agy', [yes, no, no, '›']);
  expect(result.outcome).toBe('spawned');
  expect(actions.length).toBe(2);
  expect(actions[0]).toBe('Down Enter');
  expect(actions[1]).toContain('work next');
});

test('ambiguous optional collection is never accepted', async () => {
  const { result, actions } = await runFirstRun(['Help improve data collection']);
  expect(result.outcome).toBe('refused');
  expect(actions).toEqual([]);
});

test('welcome banner with paid selection never receives keys or a work prompt', async () => {
  const { result, actions } = await runFirstRun(['Welcome to Antigravity\nEnable paid feature?\n› Yes\n  No']);
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('first-run-stuck');
  expect(actions).toEqual([]);
});

test('unrelated yes/no dialog is not mistaken for collection or a prompt', async () => {
  const { result, actions } = await runFirstRun(['Enable paid feature?\n› Yes\n  No']);
  expect(result.outcome).toBe('refused');
  expect(actions).toEqual([]);
});

test('credits after a first-run screen still closes the pane', async () => {
  const { result, actions } = await runFirstRun(['Terms of Service', 'Now using usage credits']);
  expect(result.outcome).toBe('refused');
  expect(result.refusals).toEqual(['the first screen is credits-mode — the hand would not run on the subscription']);
  expect(result.steps).toContain('pane closed (screen credits-mode)');
  expect(actions).toEqual(['Enter']);
});

test('unknown selection menu never receives the work prompt', async () => {
  const { result, actions } = await runFirstRun(['Welcome\n› Continue']);
  expect(result.outcome).toBe('refused');
  expect(actions).toEqual([]);
});

test('non-agy runtime does not handle first-run signatures', async () => {
  const { result, actions } = await runFirstRun(['Terms of Service'], 'terra');
  expect(result.outcome).toBe('spawned');
  expect(actions.length).toBe(1);
  expect(actions[0]).toContain('work next');
});

test('non-agy runtime still refuses credits', async () => {
  const { result, actions } = await runFirstRun(['Now using usage credits'], 'terra');
  expect(result.outcome).toBe('refused');
  expect(result.refusals[0]).toContain('credits-mode');
  expect(actions).toEqual([]);
});
