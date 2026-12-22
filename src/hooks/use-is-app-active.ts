import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { AppStateStatus } from 'react-native';

export const appActivityUtil = {
  // Only the two known not-in-front states count as inactive: iOS may report
  // 'unknown' at launch, and work must not wait for a change event then.
  isActive(appState: AppStateStatus | null): boolean {
    return appState !== 'background' && appState !== 'inactive';
  },
};

const subscribe = (listener: () => void): (() => void) => {
  const subscription = AppState.addEventListener('change', listener);

  return () => {
    subscription.remove();
  };
};

const getIsAppActive = (): boolean => {
  return appActivityUtil.isActive(AppState.currentState);
};

// An external store rather than state set from the event: React reads it again
// right after subscribing, so a change between the first render and the
// subscription (Face ID finishing at launch) cannot leave the app "inactive".
export const useIsAppActive = (): boolean => {
  return useSyncExternalStore(subscribe, getIsAppActive);
};
