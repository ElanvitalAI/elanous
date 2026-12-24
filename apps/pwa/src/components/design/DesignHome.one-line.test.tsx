import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DesignHomeView } from './DesignHome';

const render = (props: Partial<React.ComponentProps<typeof DesignHomeView>> = {}) =>
  renderToStaticMarkup(<DesignHomeView boards={[]} reason={null} {...props} />);

describe('Design home one-line view', () => {
  test('an action the product cannot finish is not shown', () => {
    const html = render();
    expect(html).not.toMatch(/make-two|two versions/);
    expect(render({ reason: 'no-repository' })).not.toContain('two versions');
    const onMakeTwoVersions = () => {};
    expect(render({ onMakeTwoVersions })).toMatch(/data-el="design.home.make-two"[^>]*disabled/);
    expect(render({ onMakeTwoVersions, offline: true })).toContain('Connect to the app to make two versions.');
    expect(render({ onMakeTwoVersions, reason: 'no-repository' })).toContain('Open a project folder to make two versions.');
  });
  test('shows progress, choices, link and a failure without inventing results', () => {
    expect(render({ oneLine: { at: 'working', step: 'Reviewing' } })).toContain('Reviewing');
    const compare = render({ oneLine: { at: 'compare', runId: 'r', options: [
      { id: 'a', title: 'First', preview: 'First preview' }, { id: 'b', title: 'Second', preview: 'Second preview' },
    ] }, onChooseVersion: () => {} });
    expect(compare).toContain('First preview');
    expect(compare).toContain('Second preview');
    expect(compare.match(/>Choose<\/button>/g)).toHaveLength(2);
    const link = render({ oneLine: { at: 'link', url: '/preview/1', endsAt: 'tomorrow' } });
    expect(link).toContain('href="/preview/1"');
    expect(link).toContain('Ends: tomorrow');
    const failed = render({ oneLine: { at: 'needs-human', what: 'Could not make versions.', next: 'Try again.' } });
    expect(failed).toContain('Could not make versions.');
    expect(failed).toContain('Try again.');
    expect(failed).not.toContain('design.home.one-line.link');
  });
});
