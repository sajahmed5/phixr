import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { Keyboard, Platform, TextInput, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from 'react-native';

/** Room kept clear below the focused field, so suggestions under it (e.g. the tag
 *  picker's "Create …" chip) are visible above the keyboard too. */
const ROOM_BELOW = 120;

/**
 * Scrolls a form so the field being typed in sits above the keyboard.
 *
 * For screens that lift their content with `useKeyboardHeight` padding (the post
 * composer and Edit post): the padding shrinks the ScrollView, but nothing scrolls the
 * focused field into the smaller window, so a field near the bottom (Tags) stayed under
 * the keyboard. Runs each time the keyboard finishes opening; only ever scrolls down,
 * and only when the field is actually hidden.
 *
 * Usage: pass the ScrollView ref and spread `scrollProps` onto the ScrollView.
 */
export function useKeepFocusedVisible(scrollRef: RefObject<ScrollView | null>) {
  const offset = useRef(0);

  const reveal = useCallback(() => {
    const scroll = scrollRef.current;
    const host = scroll?.getNativeScrollRef?.();
    const input = TextInput.State.currentlyFocusedInput?.();
    if (!scroll || !host || !input) return;
    host.measureInWindow((_sx, sy, _sw, sh) => {
      input.measureInWindow((_ix, iy, _iw, ih) => {
        const hiddenBy = iy + ih + ROOM_BELOW - (sy + sh);
        if (hiddenBy > 0) scroll.scrollTo({ y: offset.current + hiddenBy, animated: true });
      });
    });
  }, [scrollRef]);

  useEffect(() => {
    // After the keyboard has opened and the padding has been laid out.
    const sub = Keyboard.addListener('keyboardDidShow', () => setTimeout(reveal, 60));
    return () => sub.remove();
  }, [reveal]);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = e.nativeEvent.contentOffset.y;
  }, []);

  return {
    /** Call from a field's onFocus when the keyboard may already be open (switching fields). */
    reveal: () => setTimeout(reveal, Platform.OS === 'ios' ? 60 : 120),
    scrollProps: { onScroll, scrollEventThrottle: 32 },
  };
}
