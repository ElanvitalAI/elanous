import { expect, test } from 'bun:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { DesignHomeView } from './DesignHome';

test('ready start cards ask for a folder without starting work, including after cancellation', async () => {
  let starts = 0, picks = 0;
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<DesignHomeView lang="en" boards={[]} reason="no-repository" onCard={() => starts++} onOpenFolder={() => picks++} />); });
  for (const id of ['canvas', 'board', 'clone', 'copy']) {
    const button = view.root.findByProps({ 'data-el': `design.home.start.${id}` });
    expect(button.props.disabled).toBe(false);
    await act(async () => button.props.onClick());
    expect(view.root.findByProps({ 'data-el': 'design.home.folder-question' }).findByType('p').children.join('')).toBe('Choose or create a project folder to start.');
  }
  const question = view.root.findByProps({ 'data-el': 'design.home.folder-question' });
  await act(async () => question.findByType('button').props.onClick());
  expect(picks).toBe(1);
  expect(starts).toBe(0);
  expect(view.root.findAllByProps({ 'data-el': 'design.home.folder-question' })).toHaveLength(1);
  await act(async () => view.unmount());
});
