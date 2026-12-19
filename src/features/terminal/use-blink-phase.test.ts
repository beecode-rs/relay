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
});
