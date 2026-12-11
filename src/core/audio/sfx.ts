import type { GameEvent } from '../game/types';

export interface SfxHumanScopeOptions {
  isHuman?: boolean;
}

export interface AudioContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: unknown;
  resume(): Promise<void> | void;
  createOscillator(): OscillatorNodeLike;
  createGain(): GainNodeLike;
}

export interface AudioParamLike {
  setValueAtTime(value: number, startTime: number): void;
  exponentialRampToValueAtTime(value: number, endTime: number): void;
  linearRampToValueAtTime?(value: number, endTime: number): void;
}

export interface OscillatorNodeLike {
  type: OscillatorType;
  frequency: AudioParamLike;
  connect(destination: unknown): void;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface GainNodeLike {
  gain: AudioParamLike;
  connect(destination: unknown): void;
}

export interface SfxControllerOptions {
  /** Optional AudioContext factory for deterministic testing */
  createContext?: () => AudioContextLike | null;
  initialMuted?: boolean;
}

export interface SfxController {
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  unlockAudio(): boolean;
  attachGestureListeners(target?: EventTarget): () => void;
  playCapture(percentGained: number, options?: SfxHumanScopeOptions): void;
  playPinConquered(options?: SfxHumanScopeOptions): void;
  playRivalEliminated(options?: SfxHumanScopeOptions): void;
  playPlayerRespawn(options?: SfxHumanScopeOptions): void;
  playVictory(options?: SfxHumanScopeOptions): void;
  playPlayerEliminated(options?: SfxHumanScopeOptions): void;
  playUiTap(): void;
  playGameEvent(event: GameEvent, isEntityHuman: (entityId: number) => boolean): void;
}

interface ToneSpec {
  freqStart: number;
  freqEnd?: number;
  durationSec: number;
  delaySec?: number;
  gain?: number;
  type?: OscillatorType;
}

function defaultCreateBrowserAudioContext(): AudioContextLike | null {
  try {
    if (typeof globalThis === 'undefined') return null;
    const g = globalThis as unknown as {
      AudioContext?: new () => AudioContextLike;
      webkitAudioContext?: new () => AudioContextLike;
    };
    const Ctor = g.AudioContext ?? g.webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    return new Ctor();
  } catch {
    return null;
  }
}

export function createSfxController(options: SfxControllerOptions = {}): SfxController {
  const createCtx = options.createContext ?? defaultCreateBrowserAudioContext;
  let muted = Boolean(options.initialMuted);
  let unlocked = false;
  let ctx: AudioContextLike | null = null;

  function ensureContextFromGesture(): AudioContextLike | null {
    unlocked = true;
    try {
      if (!ctx) {
        ctx = createCtx();
      }
      if (ctx && ctx.state === 'suspended') {
        const res = ctx.resume();
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch(() => {
            // Swallow autoplay policy rejections silently
          });
        }
      }
      return ctx;
    } catch {
      return null;
    }
  }

  function getReadyContext(): AudioContextLike | null {
    if (muted || !unlocked) return null;
    try {
      if (!ctx) {
        ctx = createCtx();
      }
      if (!ctx) return null;
      if (ctx.state === 'suspended') {
        const res = ctx.resume();
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch(() => {});
        }
      }
      return ctx;
    } catch {
      return null;
    }
  }

  function scheduleTones(tones: readonly ToneSpec[]): void {
    const audio = getReadyContext();
    if (!audio) return;

    try {
      const baseTime = audio.currentTime;
      for (let i = 0; i < tones.length; i++) {
        const tone = tones[i];
        const start = baseTime + (tone.delaySec ?? 0);
        const end = start + Math.max(0.02, tone.durationSec);
        const peakGain = Math.max(0.001, Math.min(0.25, tone.gain ?? 0.1));

        const osc = audio.createOscillator();
        const gain = audio.createGain();

        osc.type = tone.type ?? 'triangle';
        osc.frequency.setValueAtTime(Math.max(40, tone.freqStart), start);
        if (tone.freqEnd !== undefined && tone.freqEnd > 0) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(40, tone.freqEnd), end);
        }

        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(peakGain, start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, end);

        osc.connect(gain);
        gain.connect(audio.destination);
        osc.start(start);
        osc.stop(end + 0.01);
      }
    } catch {
      // Never throw or log warnings on browser audio glitches
    }
  }

  function isAllowedHuman(opts?: SfxHumanScopeOptions): boolean {
    return opts?.isHuman !== false;
  }

  const controller: SfxController = {
    setMuted(nextMuted: boolean): void {
      muted = Boolean(nextMuted);
    },

    isMuted(): boolean {
      return muted;
    },

    unlockAudio(): boolean {
      const ready = ensureContextFromGesture();
      return ready !== null;
    },

    attachGestureListeners(target?: EventTarget): () => void {
      const resolvedTarget: EventTarget | null =
        target ??
        (typeof globalThis !== 'undefined' &&
        'addEventListener' in globalThis &&
        typeof (globalThis as unknown as EventTarget).addEventListener === 'function'
          ? (globalThis as unknown as EventTarget)
          : null);

      if (!resolvedTarget) {
        return () => {};
      }

      const onGesture = () => {
        ensureContextFromGesture();
      };

      try {
        resolvedTarget.addEventListener('pointerdown', onGesture, { passive: true });
        resolvedTarget.addEventListener('keydown', onGesture, { passive: true });
      } catch {
        return () => {};
      }

      return () => {
        try {
          resolvedTarget.removeEventListener('pointerdown', onGesture);
          resolvedTarget.removeEventListener('keydown', onGesture);
        } catch {
          // Ignore teardown errors
        }
      };
    },

    playCapture(percentGained: number, opts?: SfxHumanScopeOptions): void {
      if (!isAllowedHuman(opts)) return;
      const clamped = Number.isFinite(percentGained)
        ? Math.max(0, Math.min(20, percentGained))
        : 0;
      const pitchBoost = Math.min(180, clamped * 18);
      scheduleTones([
        {
          type: 'triangle',
          freqStart: 420 + pitchBoost,
          freqEnd: 580 + pitchBoost,
          durationSec: 0.09,
          gain: 0.1,
        },
        {
          type: 'sine',
          freqStart: 620 + pitchBoost,
          freqEnd: 820 + pitchBoost,
          delaySec: 0.06,
          durationSec: 0.11,
          gain: 0.09,
        },
      ]);
    },

    playPinConquered(opts?: SfxHumanScopeOptions): void {
      if (!isAllowedHuman(opts)) return;
      scheduleTones([
        { type: 'triangle', freqStart: 523.25, durationSec: 0.1, delaySec: 0, gain: 0.12 }, // C5
        { type: 'triangle', freqStart: 659.25, durationSec: 0.1, delaySec: 0.08, gain: 0.12 }, // E5
        { type: 'triangle', freqStart: 783.99, durationSec: 0.14, delaySec: 0.16, gain: 0.13 }, // G5
        { type: 'sine', freqStart: 1046.5, durationSec: 0.22, delaySec: 0.24, gain: 0.12 }, // C6
      ]);
    },

    playRivalEliminated(opts?: SfxHumanScopeOptions): void {
      if (!isAllowedHuman(opts)) return;
      scheduleTones([
        { type: 'square', freqStart: 320, freqEnd: 640, durationSec: 0.08, gain: 0.07 },
        { type: 'triangle', freqStart: 740, freqEnd: 980, delaySec: 0.055, durationSec: 0.1, gain: 0.11 },
      ]);
    },

    playPlayerRespawn(opts?: SfxHumanScopeOptions): void {
      if (!isAllowedHuman(opts)) return;
      scheduleTones([
        { type: 'sine', freqStart: 392.0, durationSec: 0.1, delaySec: 0, gain: 0.1 }, // G4
        { type: 'sine', freqStart: 523.25, durationSec: 0.12, delaySec: 0.09, gain: 0.11 }, // C5
        { type: 'triangle', freqStart: 659.25, durationSec: 0.16, delaySec: 0.18, gain: 0.11 }, // E5
      ]);
    },

    playVictory(opts?: SfxHumanScopeOptions): void {
      if (!isAllowedHuman(opts)) return;
      scheduleTones([
        { type: 'triangle', freqStart: 523.25, durationSec: 0.12, delaySec: 0, gain: 0.12 },
        { type: 'triangle', freqStart: 659.25, durationSec: 0.12, delaySec: 0.1, gain: 0.12 },
        { type: 'triangle', freqStart: 783.99, durationSec: 0.14, delaySec: 0.2, gain: 0.13 },
        { type: 'triangle', freqStart: 1046.5, durationSec: 0.34, delaySec: 0.32, gain: 0.14 },
        { type: 'sine', freqStart: 1318.5, durationSec: 0.34, delaySec: 0.32, gain: 0.09 },
      ]);
    },

    playPlayerEliminated(opts?: SfxHumanScopeOptions): void {
      if (!isAllowedHuman(opts)) return;
      scheduleTones([
        { type: 'triangle', freqStart: 440, freqEnd: 293.66, durationSec: 0.14, delaySec: 0, gain: 0.11 },
        { type: 'sine', freqStart: 293.66, freqEnd: 196.0, durationSec: 0.2, delaySec: 0.11, gain: 0.1 },
      ]);
    },

    playUiTap(): void {
      // UI tap is itself triggered by a user gesture
      ensureContextFromGesture();
      scheduleTones([
        { type: 'sine', freqStart: 680, freqEnd: 520, durationSec: 0.045, gain: 0.07 },
      ]);
    },

    playGameEvent(
      event: GameEvent,
      isEntityHuman: (entityId: number) => boolean,
    ): void {
      switch (event.type) {
        case 'CAPTURE':
          if (isEntityHuman(event.entityId)) {
            controller.playCapture(event.percentGained, { isHuman: true });
          }
          break;
        case 'PIN_CONQUERED':
          if (isEntityHuman(event.entityId)) {
            controller.playPinConquered({ isHuman: true });
          }
          break;
        case 'PLAYER_RESPAWN':
          if (isEntityHuman(event.entityId)) {
            controller.playPlayerRespawn({ isHuman: true });
          }
          break;
        case 'VICTORY':
          controller.playVictory({ isHuman: true });
          break;
        case 'ELIMINATION':
          if (isEntityHuman(event.victimId)) {
            controller.playPlayerEliminated({ isHuman: true });
          } else if (event.killerId !== null && isEntityHuman(event.killerId)) {
            controller.playRivalEliminated({ isHuman: true });
          }
          break;
        case 'ROUND_OVER':
          break;
      }
    },
  };

  return controller;
}

// Default lazy singleton — zero window/AudioContext access at module import time!
const defaultSfx = createSfxController();

export const setMuted = (muted: boolean): void => defaultSfx.setMuted(muted);
export const isMuted = (): boolean => defaultSfx.isMuted();
export const unlockAudio = (): boolean => defaultSfx.unlockAudio();
export const attachAudioGestureListeners = (target?: EventTarget): (() => void) =>
  defaultSfx.attachGestureListeners(target);

export const playCapture = (
  percentGained: number,
  options?: SfxHumanScopeOptions,
): void => defaultSfx.playCapture(percentGained, options);

export const playPinConquered = (options?: SfxHumanScopeOptions): void =>
  defaultSfx.playPinConquered(options);

export const playRivalEliminated = (options?: SfxHumanScopeOptions): void =>
  defaultSfx.playRivalEliminated(options);

export const playPlayerRespawn = (options?: SfxHumanScopeOptions): void =>
  defaultSfx.playPlayerRespawn(options);

export const playVictory = (options?: SfxHumanScopeOptions): void =>
  defaultSfx.playVictory(options);

export const playPlayerEliminated = (options?: SfxHumanScopeOptions): void =>
  defaultSfx.playPlayerEliminated(options);

export const playUiTap = (): void => defaultSfx.playUiTap();

export const playGameEventSfx = (
  event: GameEvent,
  isEntityHuman: (entityId: number) => boolean,
): void => defaultSfx.playGameEvent(event, isEntityHuman);
