import { renderHook, fireEvent } from '@testing-library/react';
import { expect, vi, it } from 'vitest';
import { useHotkey, useHotkeys, formatHotkey, type HotkeyConfig } from '../../src/hooks/use-hotkey';
it.each(['single', 'multiple'])(
  'respects editing fields, modifier combinations and cleanup in %s mode',
  (mode) => {
    const callback = vi.fn();
    const config: HotkeyConfig = { key: 'a', callback };
    const { rerender, unmount } = renderHook(
      (entry: HotkeyConfig) => (mode === 'single' ? useHotkey(entry) : useHotkeys([entry])),
      { initialProps: config }
    );
    const input = document.createElement('input');
    document.body.appendChild(input);
    try {
      expect(formatHotkey(config)).toBe('a');
      fireEvent.keyDown(input, { key: 'a' });
      fireEvent.keyDown(window, { key: 'b' });
      expect(callback).not.toHaveBeenCalled();
      expect(fireEvent.keyDown(window, { key: 'A' })).toBe(false);
      const modifiers = { ctrl: true, shift: true, alt: true, meta: true };
      expect(formatHotkey({ ...config, key: ' ', modifiers })).toBe(
        'Ctrl + Alt + Shift + ⌘ + Space'
      );
      rerender({
        ...config,
        modifiers,
        stopPropagation: true,
        preventDefault: false,
        enabled: true,
      });
      const event = { key: 'a', ctrlKey: true, shiftKey: true, metaKey: true, altKey: true };
      for (const key of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey'])
        fireEvent.keyDown(input, { ...event, [key]: false });
      expect(callback).toHaveBeenCalledTimes(1);
      expect(fireEvent.keyDown(input, event)).toBe(true);
      rerender({ ...config, enabled: false });
      fireEvent.keyDown(window, event);
      unmount();
      fireEvent.keyDown(window, event);
      expect(callback).toHaveBeenCalledTimes(2);
    } finally {
      input.remove();
    }
  }
);
