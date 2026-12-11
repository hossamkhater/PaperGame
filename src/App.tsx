import { useCallback, useEffect, useRef, useState } from 'react';
import AtlasHub from './components/AtlasHub';
import type { EndMatchSummary } from './components/EndMatchOverlay';
import GameView, { type BankAttemptPayload } from './components/GameView';
import { getPackById } from './content/packs/registry';
import type { Adm1FeatureCollection, PackCentersData } from './content/packs/types';
import {
  attachAudioGestureListeners,
  playUiTap,
  setMuted as setSfxMuted,
} from './core/audio/sfx';
import type { GameConfig, GameEvent } from './core/game/types';
import {
  buildFullEgyptArenaMask,
  buildGovernorateArenaMask,
  type ArenaMask,
} from './core/map/arenaMask';
import {
  loadAvatarShapePrefs,
  saveAvatarShapePrefs,
  type AvatarShapePreferences,
} from './core/render/avatarShapes';
import {
  createProgressStore,
  FULL_EGYPT_ARENA_ID,
  type PlayerPreferences,
  type ProgressState,
} from './core/storage/progressStore';
import { isTwoPlayerSupported } from './core/utils/device';

interface LoadedPackData {
  adm1: Adm1FeatureCollection;
  centers: PackCentersData;
}

interface CompletedReplaySession {
  arenaId: string;
  bankedPercent: number;
  attempts: number;
  conqueredPinIds: string[];
  finishedVictory: boolean;
}

export default function App() {
  const storeRef = useRef(createProgressStore());
  const maskCacheRef = useRef<Map<string, ArenaMask>>(new Map());

  const [progress, setProgress] = useState<ProgressState>(() =>
    storeRef.current.getState(),
  );
  const [avatarShapes, setAvatarShapes] = useState<AvatarShapePreferences>(() =>
    loadAvatarShapePrefs(),
  );
  const [packData, setPackData] = useState<LoadedPackData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeArenaId, setActiveArenaId] = useState<string | null>(null);
  const [matchConfig, setMatchConfig] = useState<GameConfig | null>(null);
  const [matchKey, setMatchKey] = useState(0);

  // Completed arena replay isolation: tracked purely in local session state (never mutates saved Atlas stats)
  const completedReplayRef = useRef<CompletedReplaySession | null>(null);
  const [isCompletedReplay, setIsCompletedReplay] = useState(false);

  const [twoPlayerSupported, setTwoPlayerSupported] = useState<boolean>(() =>
    isTwoPlayerSupported(),
  );

  // Sync Web Audio mute state and gesture unlock listeners
  useEffect(() => {
    setSfxMuted(progress.preferences.muted);
  }, [progress.preferences.muted]);

  useEffect(() => {
    const detach = attachAudioGestureListeners();
    return detach;
  }, []);

  // Track device 2P eligibility via isTwoPlayerSupported()
  useEffect(() => {
    const onResize = () => setTwoPlayerSupported(isTwoPlayerSupported());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Load adm1.json & centers.json ONCE at startup and cache in memory
  useEffect(() => {
    let cancelled = false;
    async function loadEgyptPack() {
      try {
        const egyptPack = getPackById('egypt');
        const adm1Url = egyptPack?.adm1Path ?? './content/packs/egypt/adm1.json';
        const centersUrl =
          egyptPack?.centersPath ?? './content/packs/egypt/centers.json';

        const [adm1Res, centersRes] = await Promise.all([
          fetch(adm1Url),
          fetch(centersUrl),
        ]);
        if (!adm1Res.ok || !centersRes.ok) {
          throw new Error('تعذر تحميل ملفات خريطة مصر');
        }
        const [adm1, centers]: [Adm1FeatureCollection, PackCentersData] =
          await Promise.all([adm1Res.json(), centersRes.json()]);

        if (!cancelled) {
          setPackData({ adm1, centers });
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'خطأ غير متوقع');
        }
      }
    }
    loadEgyptPack();
    return () => {
      cancelled = true;
    };
  }, []);

  const getOrBuildArenaMask = useCallback(
    (arenaId: string, data: LoadedPackData): ArenaMask => {
      const cached = maskCacheRef.current.get(arenaId);
      if (cached) return cached;

      const mask =
        arenaId === FULL_EGYPT_ARENA_ID
          ? buildFullEgyptArenaMask(data.adm1, data.centers.governorates)
          : (() => {
              const gov = data.centers.governorates.find((g) => g.id === arenaId);
              if (!gov) {
                throw new Error(`المحافظة غير موجودة: ${arenaId}`);
              }
              return buildGovernorateArenaMask(data.adm1, gov);
            })();

      maskCacheRef.current.set(arenaId, mask);
      return mask;
    },
    [],
  );

  const buildMatchConfig = useCallback(
    (
      arenaId: string,
      data: LoadedPackData,
      currentProgress: ProgressState,
      currentShapes: AvatarShapePreferences,
      replaySession: CompletedReplaySession | null,
      roundSeed: number,
    ): GameConfig => {
      const arenaMask = getOrBuildArenaMask(arenaId, data);
      const prefs = currentProgress.preferences;
      const effectiveMode = twoPlayerSupported ? prefs.mode : '1p';

      let initialBankedPercent = 0;
      let priorAttempts = 0;
      let initialConqueredPinIds: string[] = [];

      if (effectiveMode === '1p') {
        if (replaySession) {
          initialBankedPercent = replaySession.bankedPercent;
          priorAttempts = replaySession.attempts;
          initialConqueredPinIds = [...replaySession.conqueredPinIds];
        } else if (arenaId === FULL_EGYPT_ARENA_ID) {
          initialBankedPercent = currentProgress.fullEgyptStats.bankedPercent;
          priorAttempts = currentProgress.fullEgyptStats.attempts;
          initialConqueredPinIds = [
            ...currentProgress.fullEgyptStats.conqueredCapitalIds,
          ];
        } else {
          const govStats = currentProgress.governorateStats[arenaId];
          initialBankedPercent = govStats?.bankedPercent ?? 0;
          priorAttempts = govStats?.attempts ?? 0;
          initialConqueredPinIds = [
            ...(currentProgress.conqueredCentersByGov[arenaId] ?? []),
          ];
        }
      }

      return {
        arenaMask,
        mode: effectiveMode,
        difficulty: prefs.difficulty,
        humans:
          effectiveMode === '2p'
            ? [
                {
                  slot: 1,
                  name: prefs.player1Name,
                  colorId: prefs.player1Color,
                  shapeId: currentShapes.player1Shape,
                },
                {
                  slot: 2,
                  name: prefs.player2Name,
                  colorId: prefs.player2Color,
                  shapeId: currentShapes.player2Shape,
                },
              ]
            : [
                {
                  slot: 1,
                  name: prefs.player1Name,
                  colorId: prefs.player1Color,
                  shapeId: currentShapes.player1Shape,
                },
              ],
        seed: roundSeed,
        initialBankedPercent,
        priorAttempts,
        initialConqueredPinIds,
      };
    },
    [getOrBuildArenaMask, twoPlayerSupported],
  );

  const launchArena = useCallback(
    (arenaId: string) => {
      if (!packData) return;
      const nextKey = matchKey + 1;
      const latestProgress = storeRef.current.getState();
      const effectiveMode = twoPlayerSupported
        ? latestProgress.preferences.mode
        : '1p';

      const alreadyCompleted =
        arenaId === FULL_EGYPT_ARENA_ID
          ? latestProgress.fullEgyptStats.completed
          : Boolean(latestProgress.governorateStats[arenaId]?.completed);

      let replaySession: CompletedReplaySession | null = null;
      if (effectiveMode === '1p' && alreadyCompleted) {
        replaySession = {
          arenaId,
          bankedPercent: 0,
          attempts: 0,
          conqueredPinIds: [],
          finishedVictory: false,
        };
      }

      completedReplayRef.current = replaySession;
      setIsCompletedReplay(replaySession !== null);
      setActiveArenaId(arenaId);
      setMatchKey(nextKey);
      setMatchConfig(
        buildMatchConfig(
          arenaId,
          packData,
          latestProgress,
          avatarShapes,
          replaySession,
          2026 + nextKey * 17,
        ),
      );
    },
    [avatarShapes, buildMatchConfig, matchKey, packData, twoPlayerSupported],
  );

  const handleRematch = useCallback(() => {
    if (!packData || !activeArenaId) return;
    playUiTap();
    const nextKey = matchKey + 1;
    const latestProgress = storeRef.current.getState();
    const effectiveMode = twoPlayerSupported
      ? latestProgress.preferences.mode
      : '1p';

    let replaySession = completedReplayRef.current;
    if (effectiveMode === '1p') {
      const alreadyCompleted =
        activeArenaId === FULL_EGYPT_ARENA_ID
          ? latestProgress.fullEgyptStats.completed
          : Boolean(latestProgress.governorateStats[activeArenaId]?.completed);

      if (replaySession?.finishedVictory || (!replaySession && alreadyCompleted)) {
        // Starting a fresh replay of a newly or previously completed arena
        replaySession = {
          arenaId: activeArenaId,
          bankedPercent: 0,
          attempts: 0,
          conqueredPinIds: [],
          finishedVictory: false,
        };
      }
    } else {
      replaySession = null;
    }

    completedReplayRef.current = replaySession;
    setIsCompletedReplay(replaySession !== null);
    setMatchKey(nextKey);
    setMatchConfig(
      buildMatchConfig(
        activeArenaId,
        packData,
        latestProgress,
        avatarShapes,
        replaySession,
        2026 + nextKey * 17,
      ),
    );
  }, [
    activeArenaId,
    avatarShapes,
    buildMatchConfig,
    matchKey,
    packData,
    twoPlayerSupported,
  ]);

  const handleExitToAtlas = useCallback(() => {
    playUiTap();
    completedReplayRef.current = null;
    setIsCompletedReplay(false);
    setMatchConfig(null);
    setActiveArenaId(null);
    setProgress(storeRef.current.getState());
  }, []);

  const handleGameEvent = useCallback(
    (event: GameEvent) => {
      if (event.type === 'PIN_CONQUERED' && activeArenaId && matchConfig) {
        const humanMaxId = matchConfig.mode === '2p' ? 2 : 1;
        const isHuman = event.entityId <= humanMaxId;
        if (!isHuman) return;

        // Completed replay tracks conquered pins strictly in local session state
        if (completedReplayRef.current && matchConfig.mode === '1p') {
          if (!completedReplayRef.current.conqueredPinIds.includes(event.pinId)) {
            completedReplayRef.current = {
              ...completedReplayRef.current,
              conqueredPinIds: [
                ...completedReplayRef.current.conqueredPinIds,
                event.pinId,
              ],
            };
          }
          return;
        }

        const next = storeRef.current.recordPinConquered({
          arenaId: activeArenaId,
          pinId: event.pinId,
          isHuman: true,
        });
        setProgress(next);
      }
    },
    [activeArenaId, matchConfig],
  );

  const handleBankAttempt = useCallback((payload: BankAttemptPayload) => {
    if (completedReplayRef.current) return;
    const next = storeRef.current.bankAttempt({
      arenaId: payload.arenaId,
      attemptPercent: payload.attemptPercent,
      conqueredPinIds: payload.conqueredPinIds,
      onlyIfPositive: payload.onlyIfPositive,
    });
    setProgress(next);
  }, []);

  const handleReplayAttemptEnd = useCallback(
    (payload: { attemptPercent: number; newPinIds: string[] }) => {
      const prev = completedReplayRef.current;
      if (!prev) return;
      const mergedPins = [...prev.conqueredPinIds];
      for (const pid of payload.newPinIds) {
        if (!mergedPins.includes(pid)) mergedPins.push(pid);
      }
      completedReplayRef.current = {
        ...prev,
        bankedPercent: Math.min(100, prev.bankedPercent + payload.attemptPercent),
        attempts: prev.attempts + 1,
        conqueredPinIds: mergedPins,
      };
    },
    [],
  );

  const handleMatchEnd = useCallback(
    (summary: EndMatchSummary) => {
      if (!packData) return;
      const replayActive = Boolean(completedReplayRef.current);

      if (replayActive && summary.phase === 'VICTORY' && completedReplayRef.current) {
        completedReplayRef.current = {
          ...completedReplayRef.current,
          bankedPercent: 100,
          attempts: completedReplayRef.current.attempts + 1,
          finishedVictory: true,
        };
      }

      const combinedPinIds = [
        ...summary.p1ConqueredPinIds,
        ...(summary.p2ConqueredPinIds ?? []),
      ];
      const latest = storeRef.current.getState();
      const next = storeRef.current.handleMatchEnd({
        arenaId: summary.arenaId,
        mode: summary.mode,
        outcome: summary.phase,
        freePlay: latest.preferences.freePlay,
        isCompletedReplay: replayActive,
        percent: summary.phase === 'VICTORY' ? 100 : summary.attemptPercentEarned,
        stars: summary.stars,
        winnerSlot: summary.winnerSlot,
        conqueredPinIds: replayActive ? undefined : combinedPinIds,
        centersDataset: packData.centers,
      });
      setProgress(next);
    },
    [packData],
  );

  const handleUpdatePreferences = useCallback(
    (patch: Partial<PlayerPreferences>) => {
      const next = storeRef.current.updatePreferences(patch);
      setProgress(next);
    },
    [],
  );

  const handleUpdateAvatarShapes = useCallback(
    (patch: Partial<AvatarShapePreferences>) => {
      setAvatarShapes((prev) => saveAvatarShapePrefs({ ...prev, ...patch }));
    },
    [],
  );

  const handleSelectHomeGovernorate = useCallback((govId: string) => {
    const next = storeRef.current.setHomeGovernorate(govId);
    setProgress(next);
  }, []);

  const handleReset2PTally = useCallback(() => {
    const current = storeRef.current.getState();
    const next = storeRef.current.save({
      ...current,
      session2PTally: { p1Wins: 0, p2Wins: 0 },
    });
    setProgress(next);
  }, []);

  const handleToggleMute = useCallback(() => {
    const current = storeRef.current.getState();
    const next = storeRef.current.updatePreferences({
      muted: !current.preferences.muted,
    });
    setSfxMuted(next.preferences.muted);
    setProgress(next);
  }, []);

  const handleToggleMouseSteering = useCallback((nextEnabled: boolean) => {
    const next = storeRef.current.updatePreferences({
      mouseSteering: nextEnabled,
    });
    setProgress(next);
  }, []);

  if (matchConfig) {
    return (
      <GameView
        key={matchKey}
        config={matchConfig}
        muted={progress.preferences.muted}
        initialMouseSteering={progress.preferences.mouseSteering}
        isCompletedReplay={isCompletedReplay}
        session2PTally={progress.session2PTally}
        onGameEvent={handleGameEvent}
        onBankAttempt={handleBankAttempt}
        onReplayAttemptEnd={handleReplayAttemptEnd}
        onMatchEnd={handleMatchEnd}
        onToggleMouseSteering={handleToggleMouseSteering}
        onRematch={handleRematch}
        onExit={handleExitToAtlas}
        onToggleMute={handleToggleMute}
      />
    );
  }

  if (loadError) {
    return (
      <main
        dir="rtl"
        className="flex h-screen [height:100dvh] w-full items-center justify-center overflow-hidden bg-[#CBE9FF] p-4 text-center"
      >
        <div className="max-w-md rounded-3xl border-2 border-rose-300 bg-white p-6 shadow-xl">
          <h1 className="text-xl font-black text-rose-700">تعذر تحميل الخريطة</h1>
          <p className="mt-2 text-sm font-bold text-slate-600">{loadError}</p>
        </div>
      </main>
    );
  }

  if (!packData) {
    return (
      <main
        dir="rtl"
        data-testid="atlas-loading"
        className="flex h-screen [height:100dvh] w-full items-center justify-center overflow-hidden bg-[#CBE9FF] p-4 text-center"
      >
        <div className="rounded-3xl border-2 border-[#1E3A5F]/15 bg-white px-8 py-6 shadow-xl">
          <h1 className="text-2xl font-black text-slate-900">
            أرض الألوان — فتح مصر
          </h1>
          <p className="mt-2 text-sm font-bold text-slate-600">
            جارٍ تجهيز خريطة محافظات مصر...
          </p>
        </div>
      </main>
    );
  }

  return (
    <AtlasHub
      adm1={packData.adm1}
      centersData={packData.centers}
      progress={progress}
      avatarShapes={avatarShapes}
      twoPlayerSupported={twoPlayerSupported}
      onSelectHomeGovernorate={handleSelectHomeGovernorate}
      onUpdatePreferences={handleUpdatePreferences}
      onUpdateAvatarShapes={handleUpdateAvatarShapes}
      onReset2PTally={handleReset2PTally}
      onToggleMute={handleToggleMute}
      onStartGovernorate={launchArena}
      onStartFullEgypt={() => launchArena(FULL_EGYPT_ARENA_ID)}
    />
  );
}
