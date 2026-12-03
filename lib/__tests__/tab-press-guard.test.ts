import { renderHook } from '@testing-library/react-native';

// The tabs' place in the app-wide stack: the test fires its "slide started/finished" signals.
const listeners: Record<string, (() => void)[]> = {};
const mockNavigation = {
  addListener: (event: string, cb: () => void) => {
    (listeners[event] ??= []).push(cb);
    return () => {
      listeners[event] = listeners[event].filter((f) => f !== cb);
    };
  },
};
jest.mock('expo-router', () => ({ useNavigation: () => mockNavigation }));

// Loaded after the mock, so it sees it.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { useTabPressGuard } = require('../tab-press-guard') as typeof import('../tab-press-guard');

const emit = (event: string) => (listeners[event] ?? []).forEach((f) => f());

describe('useTabPressGuard', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    for (const k of Object.keys(listeners)) delete listeners[k];
  });
  afterEach(() => jest.useRealTimers());

  it('lets a tab tap through when nothing is sliding', async () => {
    const { result } = await renderHook(() => useTabPressGuard());
    const go = jest.fn();
    expect(result.current(go)).toBe(false);
    expect(go).not.toHaveBeenCalled(); // the tab bar switches as normal
  });

  it('holds a tab tap during a slide and does it when the slide finishes', async () => {
    const { result } = await renderHook(() => useTabPressGuard());
    const go = jest.fn();
    emit('transitionStart');
    expect(result.current(go)).toBe(true);
    expect(go).not.toHaveBeenCalled();
    emit('transitionEnd');
    expect(go).toHaveBeenCalledTimes(1);
    // Afterwards taps go straight through again.
    expect(result.current(jest.fn())).toBe(false);
  });

  it('only the last tab tapped during a slide is opened', async () => {
    const { result } = await renderHook(() => useTabPressGuard());
    const first = jest.fn();
    const second = jest.fn();
    emit('transitionStart');
    result.current(first);
    result.current(second);
    emit('transitionEnd');
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('never strands a tap if the "finished" signal is lost', async () => {
    const { result } = await renderHook(() => useTabPressGuard());
    const go = jest.fn();
    emit('transitionStart');
    result.current(go);
    jest.advanceTimersByTime(800);
    expect(go).toHaveBeenCalledTimes(1);
    // And a slide that never reported finishing doesn't block later taps.
    jest.advanceTimersByTime(1000);
    expect(result.current(jest.fn())).toBe(false);
  });
});
