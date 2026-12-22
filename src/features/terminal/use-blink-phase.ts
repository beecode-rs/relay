import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { AppStateStatus, NativeEventSubscription } from 'react-native';

import { constant } from '@/constants/constant';
import { appActivityUtil } from '@/hooks/use-is-app-active';

type BlinkListener = () => void;

type BlinkSource = {
  getSnapshot(): boolean;
  subscribe(listener: BlinkListener): () => void;
};

// One shared timer flips the phase for every blinking dot. It runs only
// while at least one dot subscribes and the app is in front, and only
// subscribed dots re-render, so a steady drawer costs nothing.
export class BlinkStore {
  private appStateSubscription: NativeEventSubscription | undefined;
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
      this.appStateSubscription = AppState.addEventListener('change', this.handleAppStateChange);
      this.handleAppStateChange(AppState.currentState);
    }

    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.appStateSubscription?.remove();
        this.appStateSubscription = undefined;
        this.stop();
      }
    };
  };

  private readonly handleAppStateChange = (appState: AppStateStatus): void => {
    if (appActivityUtil.isActive(appState)) {
      this.start();
      return;
    }
    this.stop();
  };

  private start(): void {
    if (this.intervalId !== null) {
      return;
    }
    this.intervalId = setInterval(() => {
      this.isOn = !this.isOn;
      this.notify();
    }, this.intervalMs);
  }

  private stop(): void {
    if (this.intervalId === null) {
      return;
    }
    clearInterval(this.intervalId);
    this.intervalId = null;
    // Stopped dots show the off phase.
    if (this.isOn) {
      this.isOn = false;
      this.notify();
    }
  }

  private notify(): void {
    this.listeners.forEach((listener) => {
      listener();
    });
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
