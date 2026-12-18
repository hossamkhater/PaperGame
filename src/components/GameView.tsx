import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdminUnitKind } from '../content/packs/types';
import { playGameEventSfx, playUiTap } from '../core/audio/sfx';
import {
  computeAttemptStars,
  formatConquestDisplayPercent,
  VICTORY_PERCENT_EPSILON,
} from '../core/game/constants';
import { createEngine, type GameEngine } from '../core/game/engine';
import type {
  GameConfig,
  GameEvent,
  MatchPhase,
} from '../core/game/types';
import {
  resolveActiveTargetPin,
  resolveRemainingPins,
} from '../core/map/wayfinder';
import { ArenaCanvasRenderer } from '../core/render/renderer';
import { isTwoPlayerSupported } from '../core/utils/device';
import EndMatchOverlay, { type EndMatchSummary } from './EndMatchOverlay';
import MatchHud, {
  getEliminationReasonLabelAr,
  type HudSnapshot,
  type HudToast,
  type Session2PTally,
} from './MatchHud';

export interface BankAttemptPayload {
  arenaId: string;
  attemptPercent: number;
  conqueredPinIds: string[];
  onlyIfPositive: boolean;
}

export interface GameViewProps {
  config: GameConfig;
  muted: boolean;
  initialMouseSteering?: boolean;
  isCompletedReplay?: boolean;
  pwaUpdateAvailable?: boolean;
  session2PTally?: Session2PTally;
  nextGovernorate?: { id: string; nameAr: string } | null;
  onNextGovernorate?: (govId: string) => void;
  onApplyPwaUpdate?: () => void;
  onGameEvent?: (event: GameEvent) => void;
  onBankAttempt?: (payload: BankAttemptPayload) => void;
  onReplayAttemptEnd?: (payload: {
    attemptPercent: number;
    newPinIds: string[];
  }) => void;
  onMatchEnd?: (summary: EndMatchSummary) => void;
  onToggleMouseSteering?: (nextEnabled: boolean) => void;
  onRematch: () => void;
  onExit: () => void;
  onToggleMute: () => void;
  onOpenLeaderboard?: () => void;
}

const HUD_THROTTLE_MS = 100; // Max 10Hz React HUD updates
const TOUCH_DEADZONE_PX = 10;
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

function buildHudSnapshot(
  engine: GameEngine,
  config: GameConfig,
  focusedPinId: string | null,
): HudSnapshot {
  const snap = engine.getSnapshot();
  const entities = snap.entities;
  const sorted = [...entities]
    .filter((e) => e.alive || e.isHuman)
    .sort((a, b) => b.percent - a.percent || b.ownedCells - a.ownedCells);

  const p1Entity = engine.getHuman(1)!;
  const p2Entity = config.mode === '2p' ? engine.getHuman(2) ?? null : null;
  const liveAttemptPct =
    p1Entity.alive
      ? p1Entity.attemptPercent
      : (snap.preDeathAttemptPercent ?? 0);

  const remaining = resolveRemainingPins(
    config.arenaMask.pins,
    p1Entity.conqueredPinIds,
  );
  const remainingSorted = [...remaining].sort((a, b) => {
    const da = (a.worldX - p1Entity.x) ** 2 + (a.worldY - p1Entity.y) ** 2;
    const db = (b.worldX - p1Entity.x) ** 2 + (b.worldY - p1Entity.y) ** 2;
    return da - db;
  });

  const targetRes = resolveActiveTargetPin({
    pins: config.arenaMask.pins,
    conqueredPinIds: p1Entity.conqueredPinIds,
    focusedPinId,
    playerX: p1Entity.x,
    playerY: p1Entity.y,
  });

  return {
    phase: snap.phase,
    arenaNameAr: config.arenaMask.metadata.nameAr,
    isFullEgypt: config.arenaMask.metadata.mode === 'full_egypt',
    totalPins: config.arenaMask.pins.length,
    bankedPercent: snap.initialBankedPercent,
    currentAttemptPercent: liveAttemptPct,
    cumulativeCreditSecured: snap.cumulativeCreditSecured,
    conquestReadyInAttempt: snap.conquestReadyInAttempt,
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
      attemptPercent: liveAttemptPct,
      bankedPercent: p1Entity.bankedPercent,
      totalProgress: Math.min(100, p1Entity.bankedPercent + liveAttemptPct),
      attempts: p1Entity.attempts,
      conqueredCount: p1Entity.conqueredPinIds.length,
      alive: p1Entity.alive,
    },
    p2: p2Entity
      ? {
          slot: 2,
          id: p2Entity.id,
          name: p2Entity.name,
          colorId: p2Entity.colorId,
          percent: p2Entity.percent,
          attemptPercent: p2Entity.attemptPercent,
          bankedPercent: p2Entity.bankedPercent,
          totalProgress: Math.min(100, p2Entity.bankedPercent + p2Entity.attemptPercent),
          attempts: p2Entity.attempts,
          conqueredCount: p2Entity.conqueredPinIds.length,
          alive: p2Entity.alive,
        }
      : null,
    remainingPins: remainingSorted.map((pin) => ({
      id: pin.id,
      nameAr: pin.nameAr,
      isCapital: pin.isCapital,
    })),
    activeTargetPin: targetRes.targetPin
      ? {
          id: targetRes.targetPin.id,
          nameAr: targetRes.targetPin.nameAr,
          isFocused: targetRes.isFocused,
        }
      : null,
  };
}

function buildEndMatchSummary(
  engine: GameEngine,
  config: GameConfig,
  isCompletedReplay: boolean,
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

  const attemptPercentEarned =
    snap.phase === 'VICTORY'
      ? snap.victoryType === 'deferred_cumulative'
        ? (snap.preDeathAttemptPercent ?? Math.max(0, Math.min(100, p1.attemptPercent)))
        : Math.max(0, Math.min(100, p1.attemptPercent))
      : (snap.preDeathAttemptPercent ?? p1.attemptPercent);
  const newBankedTotalPercent =
    snap.phase === 'VICTORY' || snap.victoryType !== null
      ? 100
      : snap.finalBankedPercent;

  return {
    phase: snap.phase,
    arenaId: config.arenaMask.metadata.arenaId,
    arenaNameAr: config.arenaMask.metadata.nameAr,
    isFullEgypt: config.arenaMask.metadata.mode === 'full_egypt',
    mode: config.mode,
    stars: snap.victoryStars,
    winnerSlot: snap.winnerSlot,
    isDraw: snap.isDraw,
    p1Name: p1.name,
    p1ColorId: p1.colorId,
    p1Percent: p1.percent,
    p1TotalProgress: Math.min(100, p1.bankedPercent + p1.attemptPercent),
    p1ConqueredNames: p1.conqueredPinIds.map((id) => pinNameById.get(id) ?? id),
    p1ConqueredPinIds: [...p1.conqueredPinIds],
    initialBankedPercent: snap.initialBankedPercent,
    attemptPercentEarned,
    newBankedTotalPercent,
    totalAttempts: snap.priorAttempts + 1,
    attemptNewPinIds: [...p1.attemptNewPinIds],
    attemptNewPinNames: p1.attemptNewPinIds.map((id) => pinNameById.get(id) ?? id),
    isCompletedReplay,
    eliminationReason: snap.lastEliminationReason,
    attemptPeakPercent: snap.attemptPeakPercent,
    victoryType: snap.victoryType,
    wasAlreadyConquered: snap.wasAlreadyConquered,
    p2Name: p2?.name,
    p2ColorId: p2?.colorId,
    p2Percent: p2?.percent,
    p2TotalProgress: p2
      ? Math.min(100, p2.bankedPercent + p2.attemptPercent)
      : undefined,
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
  isCompletedReplay = false,
  pwaUpdateAvailable = false,
  session2PTally,
  nextGovernorate,
  onNextGovernorate,
  onApplyPwaUpdate,
  onGameEvent,
  onBankAttempt,
  onReplayAttemptEnd,
  onMatchEnd,
  onToggleMouseSteering,
  onRematch,
  onExit,
  onToggleMute,
  onOpenLeaderboard,
}: GameViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Engine, renderer, RAF, banking guard, and input state strictly OUTSIDE React state (zero 60Hz re-renders)
  const engineRef = useRef<GameEngine | null>(null);
  const rendererRef = useRef<ArenaCanvasRenderer | null>(null);
  const heldKeysP1Ref = useRef<Set<string>>(new Set());
  const heldKeysP2Ref = useRef<Set<string>>(new Set());

  // Single-bank per attempt guard (reset strictly to false on every new attempt/rematch)
  const attemptBankedRef = useRef<boolean>(false);
  const prevConquestReadyRef = useRef<boolean>(false);

  const defaultMouseSteer =
    config.mode === '1p' &&
    isTwoPlayerSupported() &&
    (initialMouseSteering ?? true);

  // Clean Hybrid 360° Input Isolation: 'keyboard' | 'mouse'
  const inputModeRef = useRef<'keyboard' | 'mouse'>('keyboard');
  const mouseSteeringEnabledRef = useRef<boolean>(defaultMouseSteer);
  const mouseCursorRef = useRef<{ x: number; y: number } | null>(null);
  const mouseAnchorRef = useRef<{ x: number; y: number } | null>(null);

  // Invisible primary-pointer 360° touch steering (NO visual joystick ring/knob anywhere)
  const activePointerIdRef = useRef<number | null>(null);
  const touchOriginRef = useRef<{ x: number; y: number } | null>(null);

  // Latest callbacks & flags in refs so RAF loop never restarts on callback identity changes
  const onGameEventRef = useRef(onGameEvent);
  const onBankAttemptRef = useRef(onBankAttempt);
  const onReplayAttemptEndRef = useRef(onReplayAttemptEnd);
  const onMatchEndRef = useRef(onMatchEnd);
  const onToggleMuteRef = useRef(onToggleMute);
  const onApplyPwaUpdateRef = useRef(onApplyPwaUpdate);
  const isCompletedReplayRef = useRef(isCompletedReplay);
  onGameEventRef.current = onGameEvent;
  onBankAttemptRef.current = onBankAttempt;
  onReplayAttemptEndRef.current = onReplayAttemptEnd;
  onMatchEndRef.current = onMatchEnd;
  onToggleMuteRef.current = onToggleMute;
  onApplyPwaUpdateRef.current = onApplyPwaUpdate;
  isCompletedReplayRef.current = isCompletedReplay;

  const toastSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const respawnToastTimerP1Ref = useRef<number | null>(null);
  const respawnToastTimerP2Ref = useRef<number | null>(null);
  const focusedPinIdRef = useRef<string | null>(null);

  // Lightweight throttled HUD state (<= 10Hz) + UI toggles
  const [hud, setHud] = useState<HudSnapshot | null>(null);
  const [endSummary, setEndSummary] = useState<EndMatchSummary | null>(null);
  const [toast, setToast] = useState<HudToast | null>(null);
  const [respawnToasts, setRespawnToasts] = useState<{
    1: HudToast | null;
    2: HudToast | null;
  }>({ 1: null, 2: null });
  const [focusedPinId, setFocusedPinId] = useState<string | null>(null);
  focusedPinIdRef.current = focusedPinId;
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

  /**
   * Single-bank guard for 1P attempts:
   * - Elimination: ALWAYS banks pre-clear snapshot & increments attempts (or updates local replay session).
   * - Exit / pagehide: ONLY banks & increments attempts if attemptPercent > 0 (and NEVER in completed replay).
   * - Guaranteed at most ONCE per attempt via attemptBankedRef.
   */
  const bankCurrentAttemptOnce = useCallback(
    (
      reason: 'elimination' | 'exit' | 'pagehide',
      overrideAttemptPercent?: number,
    ) => {
      if (config.mode !== '1p') return;
      if (attemptBankedRef.current) return;

      const engine = engineRef.current;
      if (!engine) return;

      const snap = engine.getSnapshot();
      const p1 = engine.getHuman(1);
      if (!p1) return;

      // Terminal completed states must NEVER re-persist or inflate attempts on exit/pagehide
      if (snap.phase === 'VICTORY' || snap.phase === 'GAME_OVER' || snap.phase === 'ROUND_OVER') {
        return;
      }

      // 1P first-time conquest secured mid-run (or during deferred victory beat) -> finalize as VICTORY once!
      const isDeferredExitVictory =
        !isCompletedReplayRef.current &&
        !snap.wasAlreadyConquered &&
        (((snap.phase === 'PLAYING' || snap.phase === 'PAUSED') && snap.conquestReadyInAttempt) ||
          (snap.phase === 'ROUND_OVER_DELAY' && snap.victoryType !== null));

      if (isDeferredExitVictory) {
        attemptBankedRef.current = true;
        const pinNameById = new Map(
          config.arenaMask.pins.map((p) => [p.id, p.nameAr]),
        );
        const earned =
          snap.preDeathAttemptPercent ?? Math.max(0, Math.min(100, p1.attemptPercent));
        onMatchEndRef.current?.({
          phase: 'VICTORY',
          arenaId: config.arenaMask.metadata.arenaId,
          arenaNameAr: config.arenaMask.metadata.nameAr,
          isFullEgypt: config.arenaMask.metadata.mode === 'full_egypt',
          mode: '1p',
          stars: snap.victoryStars ?? computeAttemptStars(snap.priorAttempts + 1),
          winnerSlot: 1,
          isDraw: false,
          p1Name: p1.name,
          p1ColorId: p1.colorId,
          p1Percent: p1.percent,
          p1TotalProgress: 100,
          p1ConqueredNames: p1.conqueredPinIds.map((id) => pinNameById.get(id) ?? id),
          p1ConqueredPinIds: [...p1.conqueredPinIds],
          initialBankedPercent: snap.initialBankedPercent,
          attemptPercentEarned: earned,
          newBankedTotalPercent: 100,
          totalAttempts: snap.priorAttempts + 1,
          attemptNewPinIds: [...p1.attemptNewPinIds],
          attemptNewPinNames: p1.attemptNewPinIds.map((id) => pinNameById.get(id) ?? id),
          isCompletedReplay: false,
          eliminationReason: null,
          attemptPeakPercent: snap.attemptPeakPercent,
          victoryType: 'deferred_cumulative',
          wasAlreadyConquered: false,
          totalPins: config.arenaMask.pins.length,
        });
        return;
      }

      const rawPct =
        overrideAttemptPercent !== undefined
          ? overrideAttemptPercent
          : engine.getPreDeathAttemptPercent() ?? p1.attemptPercent;
      const pct = snap.cumulativeCreditSecured
        ? Math.max(rawPct, Math.max(0, 100 - snap.initialBankedPercent))
        : rawPct;

      // Completed arena replay NEVER calls progressStore.bankAttempt or mutates saved data!
      if (isCompletedReplayRef.current || snap.wasAlreadyConquered) {
        if (reason === 'elimination') {
          attemptBankedRef.current = true;
          onReplayAttemptEndRef.current?.({
            attemptPercent: pct,
            newPinIds: [...p1.attemptNewPinIds],
          });
        }
        return;
      }

      if ((reason === 'exit' || reason === 'pagehide') && pct <= 0) {
        return;
      }

      attemptBankedRef.current = true;
      onBankAttemptRef.current?.({
        arenaId: config.arenaMask.metadata.arenaId,
        attemptPercent: pct,
        conqueredPinIds: [...p1.attemptNewPinIds],
        onlyIfPositive: reason !== 'elimination',
      });
    },
    [config.arenaMask.metadata.arenaId, config.arenaMask.metadata.nameAr, config.arenaMask.metadata.mode, config.arenaMask.pins, config.mode],
  );

  const handleToggleMouseSteering = useCallback(() => {
    if (config.mode !== '1p') return;
    playUiTap();
    setMouseSteeringEnabled((prev) => {
      const next = !prev;
      mouseSteeringEnabledRef.current = next;
      if (!next) {
        inputModeRef.current = 'keyboard';
        if (heldKeysP1Ref.current.size === 0 && activePointerIdRef.current === null) {
          engineRef.current?.setHumanInput(1, null);
        }
      }
      onToggleMouseSteering?.(next);
      return next;
    });
  }, [config.mode, onToggleMouseSteering]);

  const showToast = useCallback((text: string, durationMs = 2400) => {
    toastSeqRef.current += 1;
    setToast({ id: toastSeqRef.current, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, durationMs);
  }, []);

  const showRespawnToast = useCallback((slot: 1 | 2, text: string) => {
    toastSeqRef.current += 1;
    const id = toastSeqRef.current;
    setRespawnToasts((prev) => ({ ...prev, [slot]: { id, text } }));
    const timerRef = slot === 1 ? respawnToastTimerP1Ref : respawnToastTimerP2Ref;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setRespawnToasts((prev) => ({ ...prev, [slot]: null }));
      timerRef.current = null;
    }, 1800);
  }, []);

  const clearAllHeldInputs = useCallback(() => {
    heldKeysP1Ref.current.clear();
    heldKeysP2Ref.current.clear();
    inputModeRef.current = 'keyboard';
    mouseAnchorRef.current = mouseCursorRef.current;
    activePointerIdRef.current = null;
    touchOriginRef.current = null;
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
      inputModeRef.current = 'keyboard';
      mouseAnchorRef.current = mouseCursorRef.current;
      engine.setHumanInput(1, v1);
    } else if (inputModeRef.current === 'keyboard' && activePointerIdRef.current === null) {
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

  const handleSelectTargetPin = useCallback(
    (pinId: string) => {
      playUiTap();
      focusedPinIdRef.current = pinId;
      setFocusedPinId(pinId);
      rendererRef.current?.setFocusedPinId(1, pinId);
      const engine = engineRef.current;
      if (engine) {
        setHud(buildHudSnapshot(engine, config, pinId));
      }
    },
    [config],
  );

  const handleTogglePause = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const phase = engine.getPhase();
    if (phase === 'PLAYING') {
      engine.pause();
      clearAllHeldInputs();
      setHud(buildHudSnapshot(engine, config, focusedPinIdRef.current));
    } else if (phase === 'PAUSED') {
      engine.resume();
      setHud(buildHudSnapshot(engine, config, focusedPinIdRef.current));
    }
  }, [clearAllHeldInputs, config]);

  // Main StrictMode-safe Engine + Renderer + RAF lifecycle
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    // Reset per-attempt guards, overlays, toasts & target pin focus for every new attempt/rematch
    attemptBankedRef.current = false;
    prevConquestReadyRef.current = false;
    focusedPinIdRef.current = null;
    setFocusedPinId(null);
    setEndSummary(null);
    setToast(null);
    setRespawnToasts({ 1: null, 2: null });

    const engine = createEngine(config);
    const renderer = new ArenaCanvasRenderer(canvas, config.arenaMask, config.mode);
    renderer.setFocusedPinId(1, null);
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
    setHud(buildHudSnapshot(engine, config, null));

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
        activePointerIdRef.current === null &&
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

        const snapAfterStep = engine.getSnapshot();
        const isEntityHuman = (entityId: number): boolean =>
          Boolean(engine.getEntityById(entityId)?.isHuman);

        for (let i = 0; i < events.length; i++) {
          const ev = events[i];
          const suppressDeferredHumanDefeatSfx =
            config.mode === '1p' &&
            ev.type === 'ELIMINATION' &&
            isEntityHuman(ev.victimId) &&
            snapAfterStep.victoryType === 'deferred_cumulative';
          if (!suppressDeferredHumanDefeatSfx) {
            playGameEventSfx(ev, isEntityHuman);
          }
          onGameEventRef.current?.(ev);

          if (ev.type === 'PIN_CONQUERED') {
            forceHudFlush = true;
            if (ev.entityId === 1 && focusedPinIdRef.current === ev.pinId) {
              focusedPinIdRef.current = null;
              setFocusedPinId(null);
              renderer.setFocusedPinId(1, null);
            }
            const prefix =
              config.arenaMask.metadata.mode === 'full_egypt'
                ? 'محافظة'
                : kindLabelAr(ev.kind);
            showToast(`تم فتح ${prefix} ${ev.nameAr}! 🏛️`);
          } else if (ev.type === 'PLAYER_RESPAWN' && config.mode === '2p') {
            const slot =
              ev.playerSlot ?? engine.getEntityById(ev.entityId)?.playerSlot ?? null;
            if (slot === 1 || slot === 2) {
              forceHudFlush = true;
              const deltaDisp = formatConquestDisplayPercent(ev.bankedDelta ?? 0);
              const bankedDisp = formatConquestDisplayPercent(ev.newBankedPercent ?? 0);
              const reasonPrefix =
                ev.reason === 'territory_disconnected'
                  ? `${getEliminationReasonLabelAr(ev.reason)} `
                  : '';
              const baseMsg =
                deltaDisp > 0
                  ? `+${deltaDisp}% ← رصيد الفتح: ${bankedDisp}% — عدت للعب!`
                  : `رصيد الفتح: ${bankedDisp}% — عدت للعب!`;
              showRespawnToast(slot, `${reasonPrefix}${baseMsg}`);
            }
          }
        }
      }

      const snapNow = engine.getSnapshot();
      const currentPhase = snapNow.phase;
      if (
        config.mode === '1p' &&
        currentPhase === 'PLAYING' &&
        !snapNow.wasAlreadyConquered &&
        !prevConquestReadyRef.current &&
        snapNow.conquestReadyInAttempt &&
        (engine.getHuman(1)?.attemptPercent ?? 0) < VICTORY_PERCENT_EPSILON
      ) {
        prevConquestReadyRef.current = true;
        forceHudFlush = true;
        showToast('🎉 حققت شروط الفتح! كمّل المحاولة وشوف هتوصل لكام!', 2200);
      }

      if (currentPhase !== lastObservedPhase) {
        lastObservedPhase = currentPhase;
        forceHudFlush = true;

        // Immediately bank pre-clear snapshot on 1P NON-victory elimination (entering ROUND_OVER_DELAY)
        if (
          currentPhase === 'ROUND_OVER_DELAY' &&
          config.mode === '1p' &&
          snapNow.victoryType === null
        ) {
          bankCurrentAttemptOnce(
            'elimination',
            engine.getPreDeathAttemptPercent() ?? 0,
          );
        }

        if (
          currentPhase === 'VICTORY' ||
          currentPhase === 'GAME_OVER' ||
          currentPhase === 'ROUND_OVER'
        ) {
          if (currentPhase === 'VICTORY') {
            // Victory handles setting bankedPercent = 100 & attempts += 1; prevent any exit/pagehide double-bank
            attemptBankedRef.current = true;
          } else if (currentPhase === 'GAME_OVER') {
            bankCurrentAttemptOnce(
              'elimination',
              engine.getPreDeathAttemptPercent() ?? 0,
            );
          }

          clearAllHeldInputs();
          if (!matchEndNotified) {
            matchEndNotified = true;
            const summary = buildEndMatchSummary(
              engine,
              config,
              isCompletedReplayRef.current,
            );
            if (summary) {
              setEndSummary(summary);
              onMatchEndRef.current?.(summary);
            }
          }
        }
      }

      renderer.setFocusedPinId(1, focusedPinIdRef.current);
      renderer.render(engine, dtSec);

      if (forceHudFlush || now - lastHudFlushTs >= HUD_THROTTLE_MS) {
        lastHudFlushTs = now;
        const p1Now = engine.getHuman(1);
        if (
          focusedPinIdRef.current &&
          p1Now?.conqueredPinIds.includes(focusedPinIdRef.current)
        ) {
          focusedPinIdRef.current = null;
          setFocusedPinId(null);
          renderer.setFocusedPinId(1, null);
        }
        setHud(buildHudSnapshot(engine, config, focusedPinIdRef.current));
      }

      rafId = window.requestAnimationFrame(frame);
    };

    renderer.render(engine, 0);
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
      touchOriginRef.current = null;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (respawnToastTimerP1Ref.current !== null) {
        window.clearTimeout(respawnToastTimerP1Ref.current);
        respawnToastTimerP1Ref.current = null;
      }
      if (respawnToastTimerP2Ref.current !== null) {
        window.clearTimeout(respawnToastTimerP2Ref.current);
        respawnToastTimerP2Ref.current = null;
      }
    };
  }, [bankCurrentAttemptOnce, clearAllHeldInputs, config, showRespawnToast, showToast]);

  // Global keyboard, blur, visibilitychange (pause only — NEVER bank!), and pagehide (bank if > 0%)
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

    // Pause ONLY on visibilitychange -> hidden (NEVER bank progress on mobile notification shade / brief app switch!)
    const onVisibilityChange = () => {
      clearAllHeldInputs();
      const engine = engineRef.current;
      if (document.hidden && engine && engine.getPhase() === 'PLAYING') {
        engine.pause();
        setHud(buildHudSnapshot(engine, config, focusedPinIdRef.current));
      }
    };

    // Bank live > 0% progress safely on pagehide (single-bank guard prevents duplicates)
    const onPageHide = () => {
      bankCurrentAttemptOnce('pagehide');
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [
    bankCurrentAttemptOnce,
    clearAllHeldInputs,
    config,
    handleTogglePause,
    syncKeyboardVectors,
  ]);

  // Pointer handlers strictly on <canvas>:
  // - Mouse: 1P 360° mouse-follow with >=8px activation threshold & 14px avatar deadzone
  // - Touch/Pen: Invisible 360° primary-pointer steering with 10px deadzone (NO visual joystick)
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

      // Invisible primary-pointer 360° touch steering
      if (activePointerIdRef.current !== null) return;
      activePointerIdRef.current = e.pointerId;
      e.currentTarget.setPointerCapture(e.pointerId);

      const rect = e.currentTarget.getBoundingClientRect();
      touchOriginRef.current = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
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

      // Invisible primary-pointer 360° touch steering
      if (activePointerIdRef.current !== e.pointerId || !touchOriginRef.current) {
        return;
      }

      const rect = e.currentTarget.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const dx = px - touchOriginRef.current.x;
      const dy = py - touchOriginRef.current.y;
      const dist = Math.hypot(dx, dy);

      if (dist >= TOUCH_DEADZONE_PX) {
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
      touchOriginRef.current = null;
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
    bankCurrentAttemptOnce('exit');
    clearAllHeldInputs();
    onExit();
  }, [bankCurrentAttemptOnce, clearAllHeldInputs, onExit]);

  const handleRematchClick = useCallback(() => {
    clearAllHeldInputs();
    onRematch();
  }, [clearAllHeldInputs, onRematch]);

  const handleApplyPwaUpdateClick = useCallback(() => {
    bankCurrentAttemptOnce('exit');
    clearAllHeldInputs();
    onApplyPwaUpdateRef.current?.();
  }, [bankCurrentAttemptOnce, clearAllHeldInputs]);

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
          hud={hud}
          toast={toast}
          respawnToasts={respawnToasts}
          muted={muted}
          mouseSteeringEnabled={mouseSteeringEnabled}
          showMouseSteerToggle={showMouseSteerToggle}
          pwaUpdateAvailable={pwaUpdateAvailable}
          session2PTally={session2PTally}
          onSelectTargetPin={handleSelectTargetPin}
          onApplyPwaUpdate={handleApplyPwaUpdateClick}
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
          nextGovernorate={nextGovernorate}
          onNextGovernorate={onNextGovernorate}
          onRematch={handleRematchClick}
          onExit={handleExitClick}
          onOpenLeaderboard={onOpenLeaderboard}
        />
      )}
    </div>
  );
}
