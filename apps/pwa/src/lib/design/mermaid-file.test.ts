import { expect, test } from 'bun:test';
import { faultOf, firstView, quietSource, themeFor, whole, zoomed } from './mermaid-file';

test('nothing of another computer is asked for while drawing; labels, colours and pictures inside the file stay', () => {
  const text = [
    'A["<img src=https://x.example/a.png onerror=go()>사진"]', 'B["<img src=\'https://x.example/b.png\'>"]', 'C@{ img: "https://x.example/c.png", label: "가" }',
    '%%{init: {"themeCSS": ".n { fill: url(https://x.example/d); } @import \'e.css\'"}}%%', 'D["주소 https://ok.example 는 글자"]', 'E@{ img: "data:image/png;base64,AA" }', 'style A fill:#fff'];
  const quiet = quietSource(text.join('\n'));
  expect(quiet).not.toContain('x.example');
  expect(quiet).not.toContain('@import');
  for (const kept of ['사진', '주소 https://ok.example 는 글자', 'data:image/png;base64,AA', 'style A fill:#fff', 'label: "가"']) expect(quiet).toContain(kept);
});

test('the line of a fault is counted as a person counts it', () => {
  const file = '---\ntitle: 그림\n---\n%% 설명\n%%{init: {\n "theme": "dark"\n}}%%\nflowchart TD\n  가 --> 나\n%% 또\n  나 --> [\n  다\n';
  expect(faultOf('Parse error on line 3:\n…', file)).toEqual({ line: 11, text: '나 --> [' });
  expect(faultOf('Parse error on line 99:', file)).toEqual({ line: 12, text: '다' });
  expect(faultOf('something else', file)).toEqual({ line: null, text: '' });
});

test('the page is dark, so is the picture, unless the file or the person chose', () => {
  expect(themeFor('default', 'flowchart TD', 'auto', true)).toBe('dark');
  expect(themeFor('default', 'flowchart TD', 'auto', false)).toBe('default');
  expect(themeFor('forest', "%%{init: {'theme':'forest'}}%%\nflowchart TD", 'auto', true)).toBe('forest');
  expect(themeFor('neutral', 'flowchart TD', 'neutral', true)).toBe('neutral');
});

test('a picture opens whole, or readable from its beginning; the point under the finger stays', () => {
  const screen = { width: 390, height: 600 };
  expect(whole({ width: 1200, height: 300 }, screen).k).toBeCloseTo(358 / 1200);
  expect(firstView({ width: 1200, height: 300 }, screen)).toMatchObject({ k: 0.45, x: 16 });
  const near = zoomed({ k: 1, x: 10, y: 20 }, 2, { x: 110, y: 120 });
  expect(near).toEqual({ k: 2, x: -90, y: -80 });
});
