import { describe, expect, it, vi } from 'vitest';
import {
  createSfxController,
  playCapture,
  playPinConquered,
  playPlayerEliminated,
  playPlayerRespawn,
  playRivalEliminated,
  playUiTap,
  playVictory,
  type AudioContextLike,
} from './sfx';

function createMockAudioContext() {
  const startedOscillators: { freqStart: number; type: OscillatorType }[] = [];
  let resumeCalls = 0;

  const ctx: AudioContextLike = {
    state: 'suspended',
    currentTime: 10,
    destination: {},
    resume() {
      resumeCalls++;
      return Promise.resolve();
    },
    createOscillator() {
      const record = { freqStart: 0, type: 'sine' as OscillatorType };
      return {
        get type() {
          return record.type;
        },
        set type(v: OscillatorType) {
          record.type = v;
        },
        frequency: {
          setValueAtTime(val: number) {
            record.freqStart = val;
          },
          exponentialRampToValueAtTime() {},
        },
        connect() {},
        start() {
          startedOscillators.push({ ...record });
        },
        stop() {},
      };
    },
    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
      };
    },
  };

  return {
    ctx,
    startedOscillators,
    getResumeCalls: () => resumeCalls,
  };
}

describe('sfx — Human-Scoped Pure Web Audio SFX', () => {
  it('is 100% safe to import and invoke in Node/SSR without window or AudioContext (zero errors/warnings)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => {
      playCapture(2.5);
      playPinConquered();
      playRivalEliminated();
      playPlayerRespawn();
      playVictory();
      playPlayerEliminated();
      playUiTap();
    }).not.toThrow();

    expect(warnSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('creates and resumes AudioContext lazily ONLY after user gesture unlock (pointerdown / keydown)', () => {
    const mock = createMockAudioContext();
    const createSpy = vi.fn(() => mock.ctx);
    const sfx = createSfxController({ createContext: createSpy });

    // Before gesture unlock: never creates AudioContext and stays silent
    sfx.playCapture(3.2);
    expect(createSpy).not.toHaveBeenCalled();
    expect(mock.startedOscillators.length).toBe(0);

    // Attach to a mock EventTarget and fire pointerdown
    const target = new EventTarget();
    const detach = sfx.attachGestureListeners(target);
    target.dispatchEvent(new Event('pointerdown'));

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(mock.getResumeCalls()).toBe(1);

    // Now human capture plays tones
    sfx.playCapture(3.2, { isHuman: true });
    expect(mock.startedOscillators.length).toBeGreaterThan(0);

    detach();
  });

  it('honors muted preference and swallows broken AudioContext exceptions silently', () => {
    const mock = createMockAudioContext();
    const sfx = createSfxController({ createContext: () => mock.ctx });
    sfx.unlockAudio();

    sfx.setMuted(true);
    sfx.playPinConquered({ isHuman: true });
    sfx.playVictory({ isHuman: true });
    sfx.playUiTap();
    expect(mock.startedOscillators.length).toBe(0);

    sfx.setMuted(false);
    sfx.playPinConquered({ isHuman: true });
    expect(mock.startedOscillators.length).toBeGreaterThan(0);

    // Throwing AudioContext factory must never throw or log
    const throwingSfx = createSfxController({
      createContext() {
        throw new Error('NotAllowedError');
      },
    });
    expect(() => {
      throwingSfx.unlockAudio();
      throwingSfx.playVictory({ isHuman: true });
    }).not.toThrow();
  });

  it('enforces strict human-only audio gating (bot-vs-bot silent; human kills & human deaths audible)', () => {
    const mock = createMockAudioContext();
    const sfx = createSfxController({ createContext: () => mock.ctx });
    sfx.unlockAudio();

    const isHuman = (id: number) => id === 1;

    // 1. Bot captures territory -> SILENT
    sfx.playGameEvent(
      { type: 'CAPTURE', entityId: 2, cellsGained: 40, percentGained: 1.5, x: 0, y: 0 },
      isHuman,
    );
    // 2. Bot conquers pin -> SILENT
    sfx.playGameEvent(
      { type: 'PIN_CONQUERED', entityId: 2, pinId: 'eg-16-banha', nameAr: 'بنها', kind: 'markaz', x: 0, y: 0 },
      isHuman,
    );
    // 3. Bot eliminates bot -> SILENT
    sfx.playGameEvent(
      { type: 'ELIMINATION', victimId: 3, killerId: 2, reason: 'rival_trail', x: 0, y: 0 },
      isHuman,
    );
    // 4. Direct call with isHuman: false -> SILENT
    sfx.playCapture(5, { isHuman: false });
    sfx.playPinConquered({ isHuman: false });
    sfx.playPlayerRespawn({ isHuman: false });
    sfx.playVictory({ isHuman: false });

    expect(mock.startedOscillators.length).toBe(0);

    // 5. Human eliminates bot -> plays rival eliminated SFX
    sfx.playGameEvent(
      { type: 'ELIMINATION', victimId: 2, killerId: 1, reason: 'rival_trail', x: 0, y: 0 },
      isHuman,
    );
    const afterRivalKill = mock.startedOscillators.length;
    expect(afterRivalKill).toBeGreaterThan(0);

    // 6. Bot eliminates human -> plays player eliminated SFX
    sfx.playGameEvent(
      { type: 'ELIMINATION', victimId: 1, killerId: 2, reason: 'rival_trail', x: 0, y: 0 },
      isHuman,
    );
    const afterHumanDeath = mock.startedOscillators.length;
    expect(afterHumanDeath).toBeGreaterThan(afterRivalKill);

    // 7. Human captures, conquers pin, respawns, and wins -> all audible
    sfx.playGameEvent(
      { type: 'CAPTURE', entityId: 1, cellsGained: 50, percentGained: 2.0, x: 0, y: 0 },
      isHuman,
    );
    const afterCap = mock.startedOscillators.length;
    expect(afterCap).toBeGreaterThan(afterHumanDeath);

    sfx.playGameEvent(
      { type: 'PIN_CONQUERED', entityId: 1, pinId: 'eg-16-banha', nameAr: 'بنها', kind: 'markaz', x: 0, y: 0 },
      isHuman,
    );
    const afterPin = mock.startedOscillators.length;
    expect(afterPin).toBeGreaterThan(afterCap);

    sfx.playGameEvent(
      { type: 'PLAYER_RESPAWN', entityId: 1, livesRemaining: 2, x: 0, y: 0 },
      isHuman,
    );
    const afterRespawn = mock.startedOscillators.length;
    expect(afterRespawn).toBeGreaterThan(afterPin);

    sfx.playGameEvent(
      { type: 'VICTORY', stars: 3, percent: 75, conqueredPinIds: ['eg-16-banha'] },
      isHuman,
    );
    expect(mock.startedOscillators.length).toBeGreaterThan(afterRespawn);
  });
});
