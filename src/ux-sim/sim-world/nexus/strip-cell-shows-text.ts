// STRIP-CELL-SHOWS-TEXT — Side terminal cells show their text instead of staying black
import { strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { CellArea } from '../../../../apps/pwa/src/components/cells/CellArea';
import { GhosttyRuntime } from '../../../../apps/pwa/src/components/terminal/ghostty/core';
import { GhosttyTerminal } from '../../../../apps/pwa/src/components/terminal/ghostty/terminal';
import { cellLayout, cellLayoutPolicy, type CellSpec, type CellState } from '../../../../apps/pwa/src/lib/cell-layout';
import { type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(join(process.cwd(), 'apps/pwa/package.json'));
const { createElement, act } = requirePwa('react') as {
  createElement: typeof import('../../../../apps/pwa/node_modules/@types/react').createElement;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { create } = requirePwa('react-test-renderer') as typeof import('../../../../apps/pwa/node_modules/@types/react-test-renderer');
type ReactTestRenderer = ReturnType<typeof create>;

const CELL = 'STRIP-CELL-SHOWS-TEXT';
const COLS = 80;
const ROWS = 24;
const CELL_HEIGHT_PX = 16; // Math.ceil(13 * 1.2) for default fontSize 13
const FRESH_PROMPT = '~/work\r\n> ';
const EXPECTED_FRESH_EMPTY_BELOW = '352px'; // (24 - 2) * 16px
const EXPECTED_FULL_EMPTY_BELOW = '0px';
const STRIP_CSS_RULE = '[data-cell-scaled] .ghostty-screen { transform: translateY(var(--term-empty-below, 0px)); }';

interface FakeStyle {
  cssText: string;
  width: string;
  height: string;
  left: string;
  top: string;
  minWidth: string;
  lineHeight: string;
  fontFamily: string;
  fontSize: string;
  color: string;
  background: string;
  display: string;
  setProperty(name: string, value: string): void;
  getPropertyValue(name: string): string;
}

interface FakeElement {
  tagName: string;
  className: string;
  textContent: string;
  readOnly: boolean;
  value: string;
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  children: FakeElement[];
  parentElement: FakeElement | null;
  ownerDocument: FakeDocument;
  style: FakeStyle;
  drawnTexts: string[];
  setAttribute(name: string, value: string): void;
  append(...nodes: FakeElement[]): void;
  remove(): void;
  addEventListener(): void;
  removeEventListener(): void;
  getContext(kind: string): unknown;
}

interface FakeDocument {
  body: FakeElement;
  createElement(tag: string): FakeElement;
}

function createFakeStyle(): FakeStyle {
  const vars = new Map<string, string>();
  return {
    cssText: '',
    width: '',
    height: '',
    left: '',
    top: '',
    minWidth: '',
    lineHeight: '',
    fontFamily: '',
    fontSize: '',
    color: '',
    background: '',
    display: '',
    setProperty(name: string, value: string) {
      vars.set(name, value);
    },
    getPropertyValue(name: string) {
      return vars.get(name) ?? '';
    },
  };
}

function createFakeDocument(): FakeDocument {
  const doc: FakeDocument = {
    body: null as unknown as FakeElement,
    createElement(tag: string): FakeElement {
      const drawnTexts: string[] = [];
      const el: FakeElement = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        readOnly: false,
        value: '',
        width: 0,
        height: 0,
        clientWidth: 800,
        clientHeight: 384,
        children: [],
        parentElement: null,
        ownerDocument: doc,
        style: createFakeStyle(),
        drawnTexts,
        setAttribute() {},
        append(...nodes: FakeElement[]) {
          for (const node of nodes) {
            node.parentElement = el;
            el.children.push(node);
          }
        },
        remove() {
          if (el.parentElement) {
            const idx = el.parentElement.children.indexOf(el);
            if (idx >= 0) el.parentElement.children.splice(idx, 1);
            el.parentElement = null;
          }
        },
        addEventListener() {},
        removeEventListener() {},
        getContext(kind: string) {
          if (kind !== '2d') return null;
          return {
            fillStyle: '',
            font: '',
            textBaseline: 'top' as CanvasTextBaseline,
            setTransform() {},
            fillRect() {},
            fillText(text: string) {
              drawnTexts.push(text);
            },
            measureText(text: string) {
              return { width: text.length * 8.4 };
            },
          };
        },
      };
      return el;
    },
  };
  doc.body = doc.createElement('body');
  return doc;
}

function findCanvas(root: FakeElement): FakeElement | null {
  if (root.tagName === 'CANVAS') return root;
  for (const child of root.children) {
    const found = findCanvas(child);
    if (found) return found;
  }
  return null;
}

async function openFreshShell(runtime: Promise<GhosttyRuntime>): Promise<{
  terminal: GhosttyTerminal;
  canvas: FakeElement;
}> {
  const doc = createFakeDocument();
  const parent = doc.createElement('div');
  const terminal = new GhosttyTerminal({ runtime, cols: COLS, rows: ROWS });
  terminal.open(parent as unknown as HTMLElement);
  await terminal.whenReady();
  terminal.write(FRESH_PROMPT);
  await Bun.sleep(40);
  const canvas = findCanvas(parent);
  if (!canvas) throw new Error('GhosttyTerminal.open did not mount a canvas element');
  return { terminal, canvas };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'Side terminal cells show their text instead of staying black',
    async run(ctx) {
      const wasmPath = join(process.cwd(), 'apps/pwa/public/libghostty/ghostty-vt.wasm');
      const wasm = readFileSync(wasmPath);
      const runtime = Promise.resolve(GhosttyRuntime.fromBytes(wasm));
      const terminals: GhosttyTerminal[] = [];
      let tree: ReactTestRenderer | undefined;
      const previousActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

      try {
        // C1: A side cell with a fresh shell shows its prompt instead of black
        const cssPath = join(process.cwd(), 'apps/pwa/src/app/globals.css');
        const css = readFileSync(cssPath, 'utf8');
        strictEqual(
          css.includes(STRIP_CSS_RULE),
          true,
          'globals.css must translate [data-cell-scaled] .ghostty-screen by --term-empty-below',
        );

        const single = await openFreshShell(runtime);
        terminals.push(single.terminal);
        strictEqual(single.terminal.cellHeight, CELL_HEIGHT_PX);
        strictEqual(single.canvas.className, 'ghostty-screen');
        const freshEmptyBelow = single.canvas.style.getPropertyValue('--term-empty-below');
        ctx.recorder.event('strip-cell.fresh-shell', {
          seed: ctx.seed,
          emptyBelow: freshEmptyBelow,
          drawnChars: single.canvas.drawnTexts.join(''),
        });
        strictEqual(
          freshEmptyBelow,
          EXPECTED_FRESH_EMPTY_BELOW,
          `fresh shell --term-empty-below must be ${EXPECTED_FRESH_EMPTY_BELOW}`,
        );
        strictEqual(
          single.canvas.drawnTexts.join('').includes('>'),
          true,
          'fresh shell canvas must draw the prompt character ">"',
        );

        // E1: The screen is full of text: The picture does not move -> fixed
        const fullLines = Array.from({ length: ROWS }, (_, i) => `line-${i + 1}`).join('\r\n');
        single.terminal.write(fullLines);
        await Bun.sleep(40);
        const fullEmptyBelow = single.canvas.style.getPropertyValue('--term-empty-below');
        ctx.recorder.event('strip-cell.full-screen', {
          seed: ctx.seed,
          emptyBelow: fullEmptyBelow,
        });
        strictEqual(
          fullEmptyBelow,
          EXPECTED_FULL_EMPTY_BELOW,
          `full screen --term-empty-below must update to ${EXPECTED_FULL_EMPTY_BELOW}`,
        );

        // U1: Four fresh shells are opened and all three side cells show their prompt
        const shells = await Promise.all([
          openFreshShell(runtime),
          openFreshShell(runtime),
          openFreshShell(runtime),
          openFreshShell(runtime),
        ]);
        for (const s of shells) terminals.push(s.terminal);

        const cellSpecs: CellSpec[] = [
          { id: 't0', kind: 'terminal', terminalId: 'term-0', launcher: 'shell' },
          { id: 't1', kind: 'terminal', terminalId: 'term-1', launcher: 'shell' },
          { id: 't2', kind: 'terminal', terminalId: 'term-2', launcher: 'shell' },
          { id: 't3', kind: 'terminal', terminalId: 'term-3', launcher: 'shell' },
        ];
        const state: CellState = {
          cells: cellSpecs,
          focus: 't0',
          companion: null,
          stripTop: [],
          view: 'focus',
          sizes: { focusRatio: null, driverRatio: null },
          driving: null,
        };
        const policy = cellLayoutPolicy();
        const layout = cellLayout(policy, state, 1180, 900, { sidebar: false, windowWidth: 1440 });

        await act(async () => {
          tree = create(
            createElement(CellArea, {
              cells: state.cells,
              focusId: state.focus,
              layout,
              policy,
              box: { w: 1180, h: 900 },
              label: (c) => c.id,
              renderBody: (c) => createElement('div', { 'data-body-for': c.id }),
              onFocus: () => {},
              onClose: () => {},
            }),
          );
        });

        const sections = tree!.root.findAll((n) => n.type === 'section');
        strictEqual(sections.length, 4, 'four shell cells must render');

        const focusSection = sections.find((n) => n.props['data-cell'] === 't0');
        strictEqual(focusSection?.props['data-cell-role'], 'focus');
        const focusScaled = focusSection?.findAll((n) => n.props['data-cell-scaled'] === 'true') ?? [];
        strictEqual(focusScaled.length, 0, 'focus cell must not be marked data-cell-scaled');

        const sideIds = ['t1', 't2', 't3'] as const;
        for (const [idx, id] of sideIds.entries()) {
          const section = sections.find((n) => n.props['data-cell'] === id);
          strictEqual(section?.props['data-cell-role'], 'strip-mini', `${id} must be in strip-mini`);
          const scaledNodes = section?.findAll((n) => n.props['data-cell-scaled'] === 'true') ?? [];
          strictEqual(scaledNodes.length, 1, `${id} must have data-cell-scaled="true"`);

          const shell = shells[idx + 1]!;
          strictEqual(shell.canvas.className, 'ghostty-screen');
          strictEqual(
            shell.canvas.style.getPropertyValue('--term-empty-below'),
            EXPECTED_FRESH_EMPTY_BELOW,
            `${id} side shell --term-empty-below must be ${EXPECTED_FRESH_EMPTY_BELOW}`,
          );
          strictEqual(
            shell.canvas.drawnTexts.join('').includes('>'),
            true,
            `${id} side shell must draw its prompt`,
          );
        }

        ctx.recorder.event('strip-cell.four-shells', {
          seed: ctx.seed,
          sideCount: sideIds.length,
          emptyBelow: EXPECTED_FRESH_EMPTY_BELOW,
        });
        ctx.recorder.event('done-when', { cell: CELL, pass: true });
        return { ok: true };
      } finally {
        if (tree) {
          await act(async () => {
            tree!.unmount();
          });
        }
        for (const terminal of terminals) terminal.dispose();
        if (previousActEnv === undefined) {
          delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
        } else {
          (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = previousActEnv;
        }
      }
    },
  },
];
