import { expect, test } from 'bun:test';
import { createDesignBoard, switchDesignDevice } from '../src/design/design-model';

export function testDesktopDeviceIds(): void {
  test('desktop switching supplies missing IDs without changing tokens or existing IDs', () => {
    const web = createDesignBoard({ id: 'board', projectId: 'project', title: 'Board', activeDevice: 'web',
      themeTokens: { '--accent': '#123456' }, frames: [{ id: 'frame', title: 'Frame', stepId: null,
        device: 'web', width: 1440, height: 900, layers: [{ id: 'root', name: 'Root', kind: 'container', tokenRefs: {},
          children: [{ id: 'button', name: 'Button', kind: 'button', tokenRefs: { fill: '--accent' } },
            { id: 'existing', name: 'Existing', kind: 'input', dataEl: 'design.layer.1', tokenRefs: {} }] }] }] });
    const desktop = switchDesignDevice(web, 'desktop');
    const root = desktop.frames[0]!.layers[0]!;
    expect([root.dataEl, root.children![0]!.dataEl, root.children![1]!.dataEl]).toEqual(['design.layer.2', 'design.layer.3', 'design.layer.1']);
    expect(desktop.themeTokens).toEqual({ '--accent': '#123456' });
    expect(root.children![0]!.tokenRefs).toEqual({ fill: '--accent' });
    expect(web.frames[0]!.layers[0]!.dataEl).toBeUndefined();
  });
}
