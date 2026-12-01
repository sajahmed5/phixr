import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { View } from 'react-native';

/** Scrolls a view into sight. Provided by the screen that owns the scroll view. */
export const RevealContext = createContext<(node: View) => void>(() => {});

/** Scrolls itself into sight whenever `on` changes to something (null: leave it be). */
export function Reveal({
  on,
  when,
  children,
}: {
  on: string | null;
  /** Checked just before scrolling: false leaves the screen where it is. */
  when?: () => boolean;
  children: ReactNode;
}) {
  const reveal = useContext(RevealContext);
  const ref = useRef<View>(null);
  const latest = useRef({ reveal, when });
  useEffect(() => {
    latest.current = { reveal, when };
  }, [reveal, when]);
  useEffect(() => {
    if (!on) return;
    // Once the new content has been laid out.
    const t = setTimeout(() => {
      if (ref.current && (latest.current.when?.() ?? true)) latest.current.reveal(ref.current);
    }, 120);
    return () => clearTimeout(t);
  }, [on]);
  // collapsable: Android must keep this view, or there's nothing to measure.
  return (
    <View ref={ref} collapsable={false}>
      {children}
    </View>
  );
}
