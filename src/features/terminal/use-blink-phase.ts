import { useSyncExternalStore } from 'react';

import { constant } from '@/constants/constant';

type BlinkListener = () => void;

type BlinkSource = {
  getSnapshot(): boolean;
  subscribe(listener: BlinkListener): () => void;
};

// One shared timer flips the phase for every blinking dot. It runs only
// while at least one dot subscribes, and only subscribed dots re-render, so a
// steady drawer costs nothing.
export class BlinkStore {
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private isOn = false;
  private readonly listeners = new Set<BlinkListener>();

  constructor(private readonly intervalMs: number = constant.tmux.sessionStatus.blinkIntervalMs) {}

  readonly getIsOn = (): boolean => {
    return this.isOn;
  };

  readonly subscribe = (listener: BlinkListener): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.start();
    }

    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stop();
      }
    };
  };

  private start(): void {
    this.intervalId = setInterval(() => {
      this.isOn = !this.isOn;
      this.listeners.forEach((listener) => {
        listener();
      });
    }, this.intervalMs);
  }

  private stop(): void {
    if (this.intervalId === null) {
      return;
    }
    clearInterval(this.intervalId);
    this.intervalId = null;
    this.isOn = false;
  }
}

const blinkStore = new BlinkStore();

const STEADY_SOURCE: BlinkSource = {
  getSnapshot: () => {
    return false;
  },
  subscribe: () => {
    return () => {
      return;
    };
  },
};

const BLINK_SOURCE: BlinkSource = {
  getSnapshot: blinkStore.getIsOn,
  subscribe: blinkStore.subscribe,
};

export const useBlinkPhase = (params: { isBlinking: boolean }): boolean => {
  const source = params.isBlinking ? BLINK_SOURCE : STEADY_SOURCE;

  return useSyncExternalStore(source.subscribe, source.getSnapshot);
};
