import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';
import type { AppStateStatus } from 'react-native';

import { useIsAppActive } from '@/hooks/use-is-app-active';

const mockAppState = (params: { initial: AppStateStatus; onSubscribe: AppStateStatus }) => {
  const listeners = new Set<(state: AppStateStatus) => void>();
  AppState.currentState = params.initial;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.add(listener);
    AppState.currentState = params.onSubscribe;

    return {
      remove: () => {
        listeners.delete(listener);
      },
    };
  });

  return {
    emit(state: AppStateStatus) {
      AppState.currentState = state;
      listeners.forEach((listener) => {
        listener(state);
      });
    },
    listeners,
  };
};

describe('useIsAppActive', () => {
  const originalState = AppState.currentState;

  afterEach(() => {
    AppState.currentState = originalState;
    jest.restoreAllMocks();
  });

  it('follows app state changes and unsubscribes on unmount', async () => {
    const { emit, listeners } = mockAppState({ initial: 'active', onSubscribe: 'active' });
    const hook = await renderHook(useIsAppActive);
    expect(hook.result.current).toBe(true);

    await act(async () => {
      emit('background');
    });
    expect(hook.result.current).toBe(false);

    await hook.unmount();
    expect(listeners.size).toBe(0);
  });

  it('catches a change that happened between the first render and the subscription', async () => {
    mockAppState({ initial: 'inactive', onSubscribe: 'active' });
    const hook = await renderHook(useIsAppActive);

    expect(hook.result.current).toBe(true);
  });
});
