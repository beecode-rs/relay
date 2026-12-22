import { AppState } from 'react-native';
import type { AppStateStatus } from 'react-native';

import { BlinkStore } from '@/features/terminal/use-blink-phase';

describe('BlinkStore', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('runs one timer only while someone listens and resets to off when the last one leaves', () => {
    const store = new BlinkStore(600);
    const firstListener = jest.fn();
    const secondListener = jest.fn();

    const unsubscribeFirst = store.subscribe(firstListener);
    const unsubscribeSecond = store.subscribe(secondListener);
    jest.advanceTimersByTime(600);

    expect(store.getIsOn()).toBe(true);
    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(secondListener).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(1);

    unsubscribeFirst();
    unsubscribeSecond();

    expect(jest.getTimerCount()).toBe(0);
    expect(store.getIsOn()).toBe(false);
  });

  it('flips the phase on every interval', () => {
    const store = new BlinkStore(600);
    store.subscribe(jest.fn());

    jest.advanceTimersByTime(1200);

    expect(store.getIsOn()).toBe(false);
  });

  it('stops while the app is not active and resumes when it returns', () => {
    const remove = jest.fn();
    let changeAppState: (state: AppStateStatus) => void = () => {
      return;
    };
    const addEventListener = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
      changeAppState = handler as (state: AppStateStatus) => void;

      return { remove };
    });
    const store = new BlinkStore(600);
    const listener = jest.fn();
    const unsubscribe = store.subscribe(listener);
    jest.advanceTimersByTime(600);

    changeAppState('background');

    expect(jest.getTimerCount()).toBe(0);
    expect(store.getIsOn()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);

    changeAppState('active');
    changeAppState('active');
    jest.advanceTimersByTime(600);

    expect(jest.getTimerCount()).toBe(1);
    expect(store.getIsOn()).toBe(true);

    unsubscribe();

    expect(remove).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    addEventListener.mockRestore();
  });
});
