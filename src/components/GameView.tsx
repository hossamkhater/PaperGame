import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdminUnitKind } from '../content/packs/types';
import { playGameEventSfx, playUiTap } from '../core/audio/sfx';
import { createEngine, type GameEngine } from '../core/game/engine';
import type {
  GameConfig,
  GameEvent,
  MatchPhase,
} from '../core/game/types';
import {
  ArenaCanvasRenderer,
  type JoystickVisualState,
} from '../core/render/renderer';
import { isTwoPlayerSupported } from '../core/utils/device';
import EndMatchOverlay, { type EndMatchSummary } from './EndMatchOverlay';
import MatchHud, {
  type HudSnapshot,
  type HudToast,
  type Session2PTally,
} from './MatchHud';

export interface GameViewProps {
  config: GameConfig;
  muted: boolean;
  initialMouseSteering?: boolean;
  session2PTally?: Session2PTally;
  onGameEvent?: (event: GameEvent) => void;
  onMatchEnd?: (summary: EndMatchSummary) => void;
  onToggleMouseSteering?: (nextEnabled: boolean) => void;
  onRematch: () => void;
  onExit: () => void;
  onToggleMute: () => void;
}

const HUD_THROTTLE_MS = 100; // Max 10Hz React HUD updates
const JOYSTICK_DEADZONE_PX = 10;
const JOYSTICK_MAX_RADIUS_PX = 52;
const MOUSE_ACTIVATE_THRESHOLD_PX = 8;
const MOUSE_AVATAR_DEADZONE_PX = 14;

const P1_WASD_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
const ARROW_CODES = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

function kindLabelAr(kind: AdminUnitKind): string {
  if (kind === 'city') return 'مدينة';
  if (kind === 'district') return 'حي';
  return 'مركز';
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    (el as HTMLElement).isContentEditable
  );
}

function buildHudSnapshot(engine: GameEngine, config: GameConfig): HudSnapshot {
  const entities = engine.getEntities();
  const sorted = [...entities]
    .filter((e) => e.alive || e.isHuman)
    .sort((a, b) => b.percent - a.percent || b.ownedCells - a.ownedCells);

  const p1Entity = engine.getHuman(1)!;
  const p2Entity = config.mode === '2p' ? engine.getHuman(2) ?? null : null;
  const maxLives = config.mode === '1p' && config.difficulty === 'easy' ? 3 : 1;

  return {
    phase: engine.getPhase(),
    arenaNameAr: config.arenaMask.metadata.nameAr,
    isFullEgypt: config.arenaMask.metadata.mode === 'full_egypt',
    totalPins: config.arenaMask.pins.length,
    leaderboard: sorted.slice(0, 4).map((e) => ({
      id: e.id,
      name: e.name,
      colorId: e.colorId,
      percent: e.percent,
      isHuman: e.isHuman,
      playerSlot: e.playerSlot,
      alive: e.alive,
    })),
    p1: {
      slot: 1,
      id: p1Entity.id,
      name: p1Entity.name,
      colorId: p1Entity.colorId,
      percent: p1Entity.percent,
      conqueredCount: p1Entity.conqueredPinIds.length,
      livesRemaining: p1Entity.livesRemaining,
      maxLives,
      alive: p1Entity.alive,
    },
    p2: p2Entity
      ? {
          slot: 2,
          id: p2Entity.id,
          name: p2Entity.name,
          colorId: p2Entity.colorId,
          percent: p2Entity.percent,
          conqueredCount: p2Entity.conqueredPinIds.length,
          livesRemaining: p2Entity.livesRemaining,
          maxLives: 1,
          alive: p2Entity.alive,
        }
      : null,
  };
}

function buildEndMatchSummary(
  engine: GameEngine,
  config: GameConfig,
): EndMatchSummary | null {
  const snap = engine.getSnapshot();
  if (
    snap.phase !== 'VICTORY' &&
    snap.phase !== 'GAME_OVER' &&
    snap.phase !== 'ROUND_OVER'
  ) {
    return null;
  }

  const pinNameById = new Map(
    config.arenaMask.pins.map((p) => [p.id, p.nameAr]),
  );
  const p1 = engine.getHuman(1)!;
  const p2 = config.mode === '2p' ? engine.getHuman(2) : undefined;

  return {
    phase: snap.phase,
    arenaId: config.arenaMask.metadata.arenaId,
    arenaNameAr: config.arenaMask.metadata.nameAr,
    isFullEgypt: config.arenaMask.metadata.mode === 'full_egypt',
    mode: config.mode,
    stars: snap.victoryStars,
    winnerSlot: snap.winnerSlot,
    p1Name: p1.name,
    p1ColorId: p1.colorId,
    p1Percent: p1.percent,
    p1ConqueredNames: p1.conqueredPinIds.map((id) => pinNameById.get(id) ?? id),
    p1ConqueredPinIds: [...p1.conqueredPinIds],
    p2Name: p2?.name,
    p2ColorId: p2?.colorId,
    p2Percent: p2?.percent,
    p2ConqueredNames: p2
      ? p2.conqueredPinIds.map((id) => pinNameById.get(id) ?? id)
      : undefined,
    p2ConqueredPinIds: p2 ? [...p2.conqueredPinIds] : undefined,
    totalPins: config.arenaMask.pins.length,
  };
}

export default function GameView({
  config,
  muted,
  initialMouseSteering,
  session2PTally,
  onGameEvent,
  onMatchEnd,
  onToggleMouseSteering,
  onRematch,
  onExit,
  onToggleMute,
}: GameViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Engine, renderer, RAF, and input state strictly OUTSIDE React state (zero 60Hz re-renders)
  const engineRef = useRef<GameEngine | null>(null);
  const rendererRef = useRef<ArenaCanvasRenderer | null>(null);
  const heldKeysP1Ref = useRef<Set<string>>(new Set());
  const heldKeysP2Ref = useRef<Set<string>>(new Set());

  const defaultMouseSteer =
    config.mode === '1p' &&
    isTwoPlayerSupported() &&
    (initialMouseSteering ?? true);

  // Clean Hybrid 360° Input Isolation: 'keyboard' | 'mouse'
  const inputModeRef = useRef<'keyboard' | 'mouse'>('keyboard');
  const mouseSteeringEnabledRef = useRef<boolean>(defaultMouseSteer);
  const mouseCursorRef = useRef<{ x: number; y: number } | null>(null);
  const mouseAnchorRef = useRef<{ x: number; y: number } | null>(null);

  // Touch / Pen primary-pointer floating virtual joystick
  const activePointerIdRef = useRef<number | null>(null);
  const joystickRef = useRef<JoystickVisualState>({
    active: false,
    originX: 0,
    originY: 0,
    currentX: 0,
    currentY: 0,
    maxRadius: JOYSTICK_MAX_RADIUS_PX,
  });

  // Latest callbacks in refs so RAF loop never restarts on callback identity changes
  const onGameEventRef = useRef(onGameEvent);
  const onMatchEndRef = useRef(onMatchEnd);
  const onToggleMuteRef = useRef(onToggleMute);
  onGameEventRef.current = onGameEvent;
  onMatchEndRef.current = onMatchEnd;
  onToggleMuteRef.current = onToggleMute;

  const toastSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  // Lightweight throttled HUD state (<= 10Hz) + UI toggles
  const [hud, setHud] = useState<HudSnapshot | null>(null);
  const [endSummary, setEndSummary] = useState<EndMatchSummary | null>(null);
  const [toast, setToast] = useState<HudToast | null>(null);
  const [mouseSteeringEnabled, setMouseSteeringEnabled] = useState<boolean>(
    () => defaultMouseSteer,
  );
  const [showMouseSteerToggle, setShowMouseSteerToggle] = useState<boolean>(
    () => config.mode === '1p' && isTwoPlayerSupported(),
  );

  useEffect(() => {
    const desktop1P = config.mode === '1p' && isTwoPlayerSupported();
    const enabled = desktop1P && (initialMouseSteering ?? true);
    mouseSteeringEnabledRef.current = enabled;
    setMouseSteeringEnabled(enabled);
    setShowMouseSteerToggle(desktop1P);
  }, [config.mode, initialMouseSteering]);

  const handleToggleMouseSteering = useCallback(() => {
    if (config.mode !== '1p') return;
    playUiTap();
    setMouseSteeringEnabled((prev) => {
      const next = !prev;
      mouseSteeringEnabledRef.current = next;
      if (!next) {
        inputModeRef.current = 'keyboard';
        if (heldKeysP1Ref.current.size === 0 && !joystickRef.current.active) {
          engineRef.current?.setHumanInput(1, null);
        }
      }
      onToggleMouseSteering?.(next);
      return next;
    });
  }, [config.mode, onToggleMouseSteering]);

  const showToast = useCallback((text: string) => {
    toastSeqRef.current += 1;
    setToast({ id: toastSeqRef.current, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2400);
  }, []);

  const clearAllHeldInputs = useCallback(() => {
    heldKeysP1Ref.current.clear();
    heldKeysP2Ref.current.clear();
    inputModeRef.current = 'keyboard';
    mouseAnchorRef.current = mouseCursorRef.current;
    activePointerIdRef.current = null;
    joystickRef.current.active = false;
    const engine = engineRef.current;
    if (engine) {
      engine.setHumanInput(1, null);
      if (config.mode === '2p') {
        engine.setHumanInput(2, null);
      }
    }
  }, [config.mode]);

  const syncKeyboardVectors = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;

    const computeVec = (
      keys: Set<string>,
      allowArrows: boolean,
    ): { dx: number; dy: number } | null => {
      let dx = 0;
      let dy = 0;
      if (keys.has('KeyA') || (allowArrows && keys.has('ArrowLeft'))) dx -= 1;
      if (keys.has('KeyD') || (allowArrows && keys.has('ArrowRight'))) dx += 1;
      if (keys.has('KeyW') || (allowArrows && keys.has('ArrowUp'))) dy -= 1;
      if (keys.has('KeyS') || (allowArrows && keys.has('ArrowDown'))) dy += 1;
      return dx !== 0 || dy !== 0 ? { dx, dy } : null;
    };

    const v1 = computeVec(heldKeysP1Ref.current, config.mode === '1p');
    if (v1) {
      // Pressing any direction key immediately enters 'keyboard' mode & cancels mouse-follow
      inputModeRef.current = 'keyboard';
      mouseAnchorRef.current = mouseCursorRef.current;
      engine.setHumanInput(1, v1);
    } else if (inputModeRef.current === 'keyboard' && !joystickRef.current.active) {
      // Releasing keyboard keys sends null so player glides straight instead of snapping to idle cursor
      engine.setHumanInput(1, null);
    }

    if (config.mode === '2p') {
      let dx2 = 0;
      let dy2 = 0;
      const k2 = heldKeysP2Ref.current;
      if (k2.has('ArrowLeft')) dx2 -= 1;
      if (k2.has('ArrowRight')) dx2 += 1;
      if (k2.has('ArrowUp')) dy2 -= 1;
      if (k2.has('ArrowDown')) dy2 += 1;
      engine.setHumanInput(2, dx2 !== 0 || dy2 !== 0 ? { dx: dx2, dy: dy2 } : null);
    }
  }, [config.mode]);

  const handleTogglePause = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const phase = engine.getPhase();
    if (phase === 'PLAYING') {
      engine.pause();
      clearAllHeldInputs();
      setHud(buildHudSnapshot(engine, config));
    } else if (phase === 'PAUSED') {
      engine.resume();
      setHud(buildHudSnapshot(engine, config));
    }
  }, [clearAllHeldInputs, config]);

  // Main StrictMode-safe Engine + Renderer + RAF lifecycle
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const engine = createEngine(config);
    const renderer = new ArenaCanvasRenderer(canvas, config.arenaMask, config.mode);
    engineRef.current = engine;
    rendererRef.current = renderer;

    const rect = container.getBoundingClientRect();
    renderer.resize(rect.width, rect.height, window.devicePixelRatio || 1);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          renderer.resize(width, height, window.devicePixelRatio || 1);
        }
      }
      setShowMouseSteerToggle(config.mode === '1p' && isTwoPlayerSupported());
    });
    resizeObserver.observe(container);

    let disposed = false;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!disposed) {
          renderer.markFullRedraw();
        }
      });
    }

    setEndSummary(null);
    setToast(null);
    setHud(buildHudSnapshot(engine, config));

    let rafId = 0;
    let lastFrameTs = performance.now();
    let lastHudFlushTs = lastFrameTs;
    let lastObservedPhase: MatchPhase = engine.getPhase();
    let matchEndNotified = false;

    const frame = (now: number) => {
      if (disposed) return;

      const dtSec = Math.min(Math.max((now - lastFrameTs) / 1000, 0), 0.05);
      lastFrameTs = now;

      // Apply continuous 360° 1P mouse-follow relative to the player's actual projected screen coordinates
      if (
        config.mode === '1p' &&
        engine.getPhase() === 'PLAYING' &&
        mouseSteeringEnabledRef.current &&
        inputModeRef.current === 'mouse' &&
        mouseCursorRef.current &&
        !joystickRef.current.active &&
        heldKeysP1Ref.current.size === 0
      ) {
        const playerScreen = renderer.getPlayerScreenPos(1);
        if (playerScreen) {
          const dx = mouseCursorRef.current.x - playerScreen.x;
          const dy = mouseCursorRef.current.y - playerScreen.y;
          if (Math.hypot(dx, dy) >= MOUSE_AVATAR_DEADZONE_PX) {
            engine.setHumanInput(1, { targetAngle: Math.atan2(dy, dx) });
          } else {
            engine.setHumanInput(1, null);
          }
        }
      }

      const events = engine.step(dtSec);

      let forceHudFlush = false;
      if (events.length > 0) {
        renderer.ingestEvents(events, engine);

        const isEntityHuman = (entityId: number): boolean =>
          Boolean(engine.getEntityById(entityId)?.isHuman);

        for (let i = 0; i < events.length; i++) {
          const ev = events[i];
          playGameEventSfx(ev, isEntityHuman);
          onGameEventRef.current?.(ev);

          if (ev.type === 'PIN_CONQUERED') {
            forceHudFlush = true;
            const prefix =
              config.arenaMask.metadata.mode === 'full_egypt'
                ? 'محافظة'
                : kindLabelAr(ev.kind);
            showToast(`تم فتح ${prefix} ${ev.nameAr}! 🏛️`);
          } else if (ev.type === 'PLAYER_RESPAWN') {
            forceHudFlush = true;
            const respawned = engine.getEntityById(ev.entityId);
            if (respawned?.isHuman) {
              showToast(
                config.mode === '2p'
                  ? `انطلاقة سريعة: ${respawned.name}! ✨`
                  : 'انطلاقة جديدة — استمر في اللعب! ✨',
              );
            }
          }
        }
      }

      const currentPhase = engine.getPhase();
      if (currentPhase !== lastObservedPhase) {
        lastObservedPhase = currentPhase;
        forceHudFlush = true;

        if (
          currentPhase === 'VICTORY' ||
          currentPhase === 'GAME_OVER' ||
          currentPhase === 'ROUND_OVER'
        ) {
          clearAllHeldInputs();
          if (!matchEndNotified) {
            matchEndNotified = true;
            const summary = buildEndMatchSummary(engine, config);
            if (summary) {
              setEndSummary(summary);
              onMatchEndRef.current?.(summary);
            }
          }
        }
      }

      renderer.render(engine, dtSec, joystickRef.current);

      if (forceHudFlush || now - lastHudFlushTs >= HUD_THROTTLE_MS) {
        lastHudFlushTs = now;
        setHud(buildHudSnapshot(engine, config));
      }

      rafId = window.requestAnimationFrame(frame);
    };

    renderer.render(engine, 0, joystickRef.current);
    rafId = window.requestAnimationFrame(frame);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      renderer.dispose();
      engineRef.current = null;
      rendererRef.current = null;
      heldKeysP1Ref.current.clear();
      heldKeysP2Ref.current.clear();
      inputModeRef.current = 'keyboard';
      mouseCursorRef.current = null;
      mouseAnchorRef.current = null;
      activePointerIdRef.current = null;
      joystickRef.current.active = false;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [clearAllHeldInputs, config, showToast]);

  // Global keyboard, blur, and visibilitychange listeners
  useEffect(() => {
    const isActiveMatchPhase = (phase: MatchPhase): boolean =>
      phase === 'PLAYING' || phase === 'PAUSED' || phase === 'ROUND_OVER_DELAY';

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(document.activeElement)) return;
      const engine = engineRef.current;
      if (!engine) return;
      const phase = engine.getPhase();

      if (e.code === 'KeyM') {
        onToggleMuteRef.current();
        return;
      }

      if (
        (e.code === 'Space' || e.code === 'KeyP') &&
        (phase === 'PLAYING' || phase === 'PAUSED')
      ) {
        if (e.code === 'Space') e.preventDefault();
        if (!e.repeat) {
          handleTogglePause();
        }
        return;
      }

      if (!isActiveMatchPhase(phase)) return;

      const isArrow = ARROW_CODES.has(e.code);
      const isWasd = P1_WASD_CODES.has(e.code);

      if (isArrow) {
        e.preventDefault();
      }

      if (phase !== 'PLAYING') return;

      if (config.mode === '1p') {
        if (isWasd || isArrow) {
          heldKeysP1Ref.current.add(e.code);
          syncKeyboardVectors();
        }
      } else {
        if (isWasd) {
          heldKeysP1Ref.current.add(e.code);
          syncKeyboardVectors();
        } else if (isArrow) {
          heldKeysP2Ref.current.add(e.code);
          syncKeyboardVectors();
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (heldKeysP1Ref.current.delete(e.code) || heldKeysP2Ref.current.delete(e.code)) {
        syncKeyboardVectors();
      }
    };

    const onBlur = () => {
      clearAllHeldInputs();
    };

    const onVisibilityChange = () => {
      clearAllHeldInputs();
      const engine = engineRef.current;
      if (document.hidden && engine && engine.getPhase() === 'PLAYING') {
        engine.pause();
        setHud(buildHudSnapshot(engine, config));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [clearAllHeldInputs, config, handleTogglePause, syncKeyboardVectors]);

  // Pointer handlers strictly on <canvas>:
  // - Mouse: 1P 360° mouse-follow with >=8px activation threshold & 14px avatar deadzone
  // - Touch/Pen: 1P primary-pointer 360° analog virtual joystick with 10px deadzone
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (config.mode !== '1p') return;
      const engine = engineRef.current;
      if (!engine || engine.getPhase() !== 'PLAYING') return;

      if (e.pointerType === 'mouse') {
        if (!mouseSteeringEnabledRef.current) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const pos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        mouseCursorRef.current = pos;
        mouseAnchorRef.current = pos;
        inputModeRef.current = 'mouse';
        return;
      }

      // Touch / Pen primary-pointer virtual joystick
      if (activePointerIdRef.current !== null) return;
      activePointerIdRef.current = e.pointerId;
      e.currentTarget.setPointerCapture(e.pointerId);

      const rect = e.currentTarget.getBoundingClientRect();
      const ox = e.clientX - rect.left;
      const oy = e.clientY - rect.top;

      joystickRef.current = {
        active: true,
        originX: ox,
        originY: oy,
        currentX: ox,
        currentY: oy,
        maxRadius: JOYSTICK_MAX_RADIUS_PX,
      };
    },
    [config.mode],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (config.mode !== '1p') return;
      const engine = engineRef.current;
      if (!engine || engine.getPhase() !== 'PLAYING') return;

      if (e.pointerType === 'mouse') {
        if (!mouseSteeringEnabledRef.current) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        mouseCursorRef.current = { x: mx, y: my };

        if (inputModeRef.current !== 'mouse') {
          if (!mouseAnchorRef.current) {
            mouseAnchorRef.current = { x: mx, y: my };
            return;
          }
          const moved = Math.hypot(
            mx - mouseAnchorRef.current.x,
            my - mouseAnchorRef.current.y,
          );
          if (moved >= MOUSE_ACTIVATE_THRESHOLD_PX && heldKeysP1Ref.current.size === 0) {
            inputModeRef.current = 'mouse';
          }
        }
        return;
      }

      // Touch / Pen virtual joystick
      if (activePointerIdRef.current !== e.pointerId || !joystickRef.current.active) {
        return;
      }

      const rect = e.currentTarget.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const dx = px - joystickRef.current.originX;
      const dy = py - joystickRef.current.originY;
      const dist = Math.hypot(dx, dy);

      const clampedDist = Math.min(dist, JOYSTICK_MAX_RADIUS_PX);
      if (dist > 0.001) {
        joystickRef.current.currentX =
          joystickRef.current.originX + (dx / dist) * clampedDist;
        joystickRef.current.currentY =
          joystickRef.current.originY + (dy / dist) * clampedDist;
      }

      if (dist >= JOYSTICK_DEADZONE_PX) {
        engine.setHumanInput(1, { dx, dy });
      } else {
        engine.setHumanInput(1, null);
      }
    },
    [config.mode],
  );

  const handlePointerRelease = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.pointerType === 'mouse') return;
      if (activePointerIdRef.current !== e.pointerId) return;
      activePointerIdRef.current = null;
      joystickRef.current.active = false;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore if pointer already released
      }
      const engine = engineRef.current;
      if (engine && heldKeysP1Ref.current.size === 0) {
        engine.setHumanInput(1, null);
      }
    },
    [],
  );

  const handleExitClick = useCallback(() => {
    clearAllHeldInputs();
    onExit();
  }, [clearAllHeldInputs, onExit]);

  const handleRematchClick = useCallback(() => {
    clearAllHeldInputs();
    onRematch();
  }, [clearAllHeldInputs, onRematch]);

  return (
    <div
      ref={containerRef}
      data-testid="game-view"
      className="relative h-[100dvh] w-full overflow-hidden bg-[#CBE9FF] select-none"
    >
      <canvas
        ref={canvasRef}
        data-testid="game-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerRelease}
        onPointerCancel={handlePointerRelease}
        onContextMenu={(e) => e.preventDefault()}
        className="block h-full w-full touch-none"
      />

      {hud && (
        <MatchHud
          mode={config.mode}
          difficulty={config.difficulty}
          hud={hud}
          toast={toast}
          muted={muted}
          mouseSteeringEnabled={mouseSteeringEnabled}
          showMouseSteerToggle={showMouseSteerToggle}
          session2PTally={session2PTally}
          onTogglePause={handleTogglePause}
          onToggleMute={onToggleMute}
          onToggleMouseSteering={handleToggleMouseSteering}
          onExit={handleExitClick}
        />
      )}

      {endSummary && (
        <EndMatchOverlay
          summary={endSummary}
          session2PTally={session2PTally}
          onRematch={handleRematchClick}
          onExit={handleExitClick}
        />
      )}
    </div>
  );
}
