import { useLayoutEffect, useRef, useState } from 'react';

import { constant } from '@/constants/constant';
import type { TerminalSession } from '@/services/terminal/terminal-session';
import type { TerminalSnapshot } from '@/services/terminal/terminal-serializer';

export const EMPTY_SNAPSHOT: TerminalSnapshot = {
  columnCount: 0,
  rows: [],
  cursor: { x: 0, y: 0 },
  firstLine: 0,
  isAlternateBuffer: false,
  viewportRowCount: 0,
};

// The screen content of one session, refreshed by its output at most once per
// refreshIntervalMs. A hidden terminal neither listens nor serializes.
export const useTerminalSnapshot = (params: {
  session: Pick<TerminalSession, 'snapshot' | 'subscribeOutput'> | null;
  isVisible: boolean;
}): TerminalSnapshot => {
  const { session, isVisible } = params;
  const [snapshot, setSnapshot] = useState<TerminalSnapshot>(() => {
    return session?.snapshot() ?? EMPTY_SNAPSHOT;
  });
  const lastRefreshAtMsRef = useRef(0);

  // Set during render, not in an effect, so no frame shows the previous
  // server's content, or the content from before the terminal was hidden.
  const [watched, setWatched] = useState({ session, isVisible });
  if (watched.session !== session || watched.isVisible !== isVisible) {
    setWatched({ session, isVisible });
    if (watched.session !== session || isVisible) {
      setSnapshot(session?.snapshot() ?? EMPTY_SNAPSHOT);
    }
  }

  // A layout effect subscribes within the commit: output parsed between the
  // render above and a later passive effect would otherwise go unnoticed.
  useLayoutEffect(() => {
    if (session === null || !isVisible) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = (): void => {
      timer = null;
      lastRefreshAtMsRef.current = Date.now();
      setSnapshot(session.snapshot());
    };
    const unsubscribe = session.subscribeOutput(() => {
      if (timer !== null) {
        return;
      }
      const { refreshIntervalMs } = constant.terminal;
      const delayMs = lastRefreshAtMsRef.current + refreshIntervalMs - Date.now();
      // Capped as well: a clock set back must not hold the screen still.
      timer = setTimeout(flush, Math.min(refreshIntervalMs, Math.max(0, delayMs)));
    });

    return () => {
      unsubscribe();
      if (timer !== null) {
        clearTimeout(timer);
      }
    };
  }, [session, isVisible]);

  return snapshot;
};
