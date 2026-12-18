import { useEffect, useRef, useState } from 'react';
import {
  formatConquestDisplayPercent,
  VICTORY_PERCENT_EPSILON,
} from '../core/game/constants';
import type {
  EliminationReason,
  GameMode,
  MatchPhase,
  PlayerSlot,
} from '../core/game/types';

export function getEliminationReasonLabelAr(reason: EliminationReason): string {
  switch (reason) {
    case 'territory_disconnected':
      return 'انقطع اتصالك بأرضك!';
    case 'zero_territory':
      return 'نفدت أراضيك بالكامل!';
    case 'rival_trail':
      return 'تم قطع مسارك!';
    case 'head_on':
      return 'اصطدام مباشر!';
    case 'self_trail':
      return 'اصطدمت بمسارك!';
    case 'wall':
      return 'خرجت عن حدود الساحة!';
  }
}
import { resolvePlayerColor } from '../core/render/palette';

export interface HudLeaderboardRow {
  id: number;
  name: string;
  colorId: string;
  percent: number;
  isHuman: boolean;
  playerSlot: PlayerSlot | null;
  alive: boolean;
}

export interface HudPlayerSummary {
  slot: PlayerSlot;
  id: number;
  name: string;
  colorId: string;
  percent: number;
  attemptPercent: number;
  bankedPercent: number;
  totalProgress: number;
  attempts: number;
  conqueredCount: number;
  alive: boolean;
}

export interface HudRemainingPinItem {
  id: string;
  nameAr: string;
  isCapital: boolean;
}

export interface HudActiveTargetPin {
  id: string;
  nameAr: string;
  isFocused: boolean;
}

export interface HudToast {
  id: number;
  text: string;
}

export interface HudSnapshot {
  phase: MatchPhase;
  arenaNameAr: string;
  isFullEgypt: boolean;
  totalPins: number;
  bankedPercent: number;
  currentAttemptPercent: number;
  cumulativeCreditSecured: boolean;
  conquestReadyInAttempt: boolean;
  leaderboard: HudLeaderboardRow[];
  p1: HudPlayerSummary;
  p2: HudPlayerSummary | null;
  remainingPins: HudRemainingPinItem[];
  activeTargetPin: HudActiveTargetPin | null;
}

export interface Session2PTally {
  p1Wins: number;
  p2Wins: number;
}

export interface MatchHudProps {
  mode: GameMode;
  hud: HudSnapshot;
  toast: HudToast | null;
  respawnToasts?: { 1: HudToast | null; 2: HudToast | null };
  muted: boolean;
  mouseSteeringEnabled: boolean;
  showMouseSteerToggle: boolean;
  pwaUpdateAvailable?: boolean;
  session2PTally?: Session2PTally;
  onSelectTargetPin: (pinId: string) => void;
  onApplyPwaUpdate?: () => void;
  onTogglePause: () => void;
  onToggleMute: () => void;
  onToggleMouseSteering: () => void;
  onExit: () => void;
}

function PauseIcon({ paused }: { paused: boolean }) {
  if (paused) {
    return (
      <svg
        viewBox="0 0 24 24"
        className="h-5 w-5 fill-[#0F172A]"
        aria-hidden="true"
      >
        <path d="M8 5.14v14l11-7-11-7z" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5 fill-[#0F172A]"
      aria-hidden="true"
    >
      <rect x="6" y="5" width="4" height="14" rx="1.2" />
      <rect x="14" y="5" width="4" height="14" rx="1.2" />
    </svg>
  );
}

function SoundIcon({ muted }: { muted: boolean }) {
  if (muted) {
    return (
      <svg
        viewBox="0 0 24 24"
        className="h-5 w-5"
        fill="none"
        stroke="#FF2A3C"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M11 5L6 9H2v6h4l5 4V5z" fill="#FF2A3C" />
        <line x1="22" y1="9" x2="16" y2="15" />
        <line x1="16" y1="9" x2="22" y2="15" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="#0F172A"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M11 5L6 9H2v6h4l5 4V5z" fill="#0F172A" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  );
}

function MouseIcon({ enabled }: { enabled: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke={enabled ? '#0F172A' : '#94A3B8'}
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="6" y="3" width="12" height="18" rx="6" />
      <line x1="12" y1="7" x2="12" y2="11" />
      {!enabled && (
        <line x1="4" y1="4" x2="20" y2="20" stroke="#FF2A3C" strokeWidth="2.4" />
      )}
    </svg>
  );
}

export default function MatchHud({
  mode,
  hud,
  toast,
  respawnToasts,
  muted,
  mouseSteeringEnabled,
  showMouseSteerToggle,
  pwaUpdateAvailable = false,
  session2PTally,
  onSelectTargetPin,
  onApplyPwaUpdate,
  onTogglePause,
  onToggleMute,
  onToggleMouseSteering,
  onExit,
}: MatchHudProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverAreaRef = useRef<HTMLDivElement | null>(null);

  const isPaused = hud.phase === 'PAUSED';
  const pinTerm = hud.isFullEgypt ? 'العواصم' : 'المراكز';
  const remainingTerm = hud.isFullEgypt ? 'العواصم المتبقية' : 'المراكز المتبقية';
  const rawTotalPercent = hud.cumulativeCreditSecured
    ? 100
    : Math.min(100, hud.bankedPercent + hud.currentAttemptPercent);
  const displayTotalPercent = formatConquestDisplayPercent(rawTotalPercent);
  const displayAttemptPercent = formatConquestDisplayPercent(hud.currentAttemptPercent);
  const hasFullPercent =
    hud.cumulativeCreditSecured || rawTotalPercent >= VICTORY_PERCENT_EPSILON;
  const hasAllPins = hud.totalPins === 0 || hud.remainingPins.length === 0;
  const bankedBarPct = hud.cumulativeCreditSecured
    ? 100
    : Math.max(0, Math.min(100, hud.bankedPercent));
  const liveBarPct = hud.cumulativeCreditSecured
    ? 0
    : Math.max(0, Math.min(100 - bankedBarPct, hud.currentAttemptPercent));

  // Close popover if match pauses/ends or all pins are conquered
  useEffect(() => {
    if (
      isPaused ||
      hud.remainingPins.length === 0 ||
      hud.phase === 'VICTORY' ||
      hud.phase === 'GAME_OVER' ||
      hud.phase === 'ROUND_OVER'
    ) {
      setPopoverOpen(false);
    }
  }, [hud.phase, hud.remainingPins.length, isPaused]);

  // Close popover on outside tap/click or Escape key
  useEffect(() => {
    if (!popoverOpen) return;

    const onPointerDownOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && popoverAreaRef.current?.contains(target)) {
        return;
      }
      setPopoverOpen(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPopoverOpen(false);
      }
    };

    document.addEventListener('pointerdown', onPointerDownOutside);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDownOutside);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [popoverOpen]);

  const stopCanvasPointer = (e: React.PointerEvent) => {
    e.stopPropagation();
  };

  const targetBadgeLabel =
    hud.activeTargetPin && hud.remainingPins.length > 0
      ? hud.remainingPins.length === 1
        ? `المتبقي: ${hud.activeTargetPin.nameAr}`
        : hud.activeTargetPin.isFocused
          ? `الهدف: ${hud.activeTargetPin.nameAr}`
          : `الأقرب: ${hud.activeTargetPin.nameAr}`
      : null;

  const renderRemainingCentersPopover = (alignClass = 'start-0') => {
    if (!popoverOpen || hud.remainingPins.length === 0) return null;
    return (
      <div
        dir="rtl"
        data-testid="hud-remaining-centers-popover"
        onPointerDown={stopCanvasPointer}
        className={`absolute ${alignClass} top-full z-30 mt-1.5 flex max-h-[42dvh] w-[min(85vw,248px)] flex-col overflow-hidden rounded-2xl border-2 border-slate-900/15 bg-white/95 shadow-xl backdrop-blur-sm`}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-3 py-2">
          <span className="text-xs font-black text-slate-900">
            {remainingTerm} ({hud.remainingPins.length})
          </span>
          <button
            type="button"
            onPointerDown={stopCanvasPointer}
            onClick={() => setPopoverOpen(false)}
            aria-label="إغلاق قائمة المراكز المتبقية"
            className="flex h-6 w-6 items-center justify-center rounded-lg bg-slate-100 text-xs font-black text-slate-600 hover:bg-slate-200"
          >
            ✕
          </button>
        </div>

        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto p-1.5">
          {hud.remainingPins.map((pin) => {
            const isSelectedTarget = hud.activeTargetPin?.id === pin.id;
            return (
              <li key={pin.id}>
                <button
                  type="button"
                  data-testid={`remaining-center-${pin.id}`}
                  onPointerDown={stopCanvasPointer}
                  onClick={() => {
                    onSelectTargetPin(pin.id);
                    setPopoverOpen(false);
                  }}
                  className={`flex min-h-[38px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-right text-xs font-bold transition active:scale-[0.98] ${
                    isSelectedTarget
                      ? 'bg-rose-50 text-rose-800 ring-1 ring-rose-300'
                      : 'text-slate-800 hover:bg-slate-100'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-[#FF2A3C]" />
                    <span className="truncate font-black">{pin.nameAr}</span>
                    {pin.isCapital && (
                      <span className="shrink-0 text-[10px] text-amber-600">★</span>
                    )}
                  </span>
                  {isSelectedTarget && (
                    <span className="shrink-0 rounded-md bg-rose-100 px-1.5 py-0.5 text-[10px] font-black text-rose-700">
                      {hud.activeTargetPin?.isFocused ? 'محدد' : 'الأقرب'}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between p-2.5 sm:p-3">
      {/* Top Bar */}
      {mode === '2p' && hud.p2 ? (
        /* 2P Split-Screen Header: dir="ltr" guarantees physical LEFT = P1 (WASD) & physical RIGHT = P2 (Arrows) */
        <div
          dir="ltr"
          className="flex w-full items-start justify-between gap-2"
          data-testid="hud-2p-topbar"
        >
          {/* Physical LEFT: Player 1 (WASD) */}
          <div ref={popoverAreaRef} className="pointer-events-auto relative">
            {(() => {
              const p1Theme = resolvePlayerColor(hud.p1.colorId);
              const p1Display = formatConquestDisplayPercent(hud.p1.totalProgress);
              const p1Full = hud.p1.totalProgress >= VICTORY_PERCENT_EPSILON;
              const p1BankedW = Math.max(0, Math.min(100, hud.p1.bankedPercent));
              const p1LiveW = Math.max(0, Math.min(100 - p1BankedW, hud.p1.attemptPercent));
              const p1AllPins = hud.totalPins === 0 || hud.p1.conqueredCount >= hud.totalPins;
              return (
                <div
                  dir="rtl"
                  data-testid="hud-p1"
                  className="flex min-w-[205px] flex-col gap-1 rounded-2xl border-2 border-slate-900/15 bg-white/95 px-3 py-2 shadow-md backdrop-blur-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="h-3.5 w-3.5 shrink-0 rounded-sm border border-slate-900/20 shadow-inner"
                        style={{ backgroundColor: p1Theme.fill }}
                      />
                      <span className="max-w-[96px] truncate text-sm font-black text-slate-900">
                        {hud.p1.name}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                        WASD
                      </span>
                    </div>
                    <button
                      type="button"
                      data-testid="hud-centers-counter"
                      onPointerDown={stopCanvasPointer}
                      onClick={() => {
                        if (hud.remainingPins.length > 0) {
                          setPopoverOpen((v) => !v);
                        }
                      }}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-black ${
                        p1AllPins
                          ? 'bg-[#00D64B]/20 text-[#009E36]'
                          : 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                      }`}
                    >
                      <span>
                        {pinTerm}: {hud.p1.conqueredCount}/{hud.totalPins}
                      </span>
                      {hud.remainingPins.length > 0 ? (
                        <span aria-hidden="true" className="text-[10px]">
                          ▾
                        </span>
                      ) : (
                        <span aria-hidden="true">✓</span>
                      )}
                    </button>
                  </div>

                  <div>
                    <div className="mb-0.5 flex items-center justify-between gap-2 text-[11px] font-black">
                      <span
                        data-testid="hud-p1-banked-label"
                        className={p1Full ? 'text-[#009E36]' : 'text-slate-800'}
                      >
                        رصيد الفتح: {p1Display}%{p1Full ? ' ✓' : ''}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {hud.p1.attempts > 0 ? `محاولات: ${hud.p1.attempts + 1}` : ''}
                      </span>
                    </div>
                    <div
                      data-testid="hud-p1-banked-bar"
                      role="progressbar"
                      aria-label={`رصيد فتح ${hud.p1.name}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={p1Display}
                      className="flex h-2 w-full overflow-hidden rounded-full border border-slate-200 bg-slate-100"
                    >
                      <div
                        className="h-full bg-[#009E36] transition-[width] duration-150"
                        style={{ width: `${p1BankedW}%` }}
                      />
                      <div
                        className="h-full bg-[#4ADE80] transition-[width] duration-150"
                        style={{ width: `${p1LiveW}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })()}
            {renderRemainingCentersPopover('left-0')}
          </div>

          {/* Center Controls + 2P Session Tally */}
          <div className="pointer-events-auto flex flex-col items-center gap-1">
            <div className="flex items-center gap-1.5 rounded-2xl border-2 border-slate-900/15 bg-white/95 px-2.5 py-1.5 shadow-md backdrop-blur-sm">
              <button
                type="button"
                onPointerDown={stopCanvasPointer}
                onClick={onTogglePause}
                aria-label={isPaused ? 'استئناف اللعب' : 'إيقاف مؤقت'}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-slate-100 text-[#0F172A] transition hover:bg-slate-200 active:scale-95"
              >
                <PauseIcon paused={isPaused} />
              </button>

              <div
                dir="ltr"
                className="flex flex-col items-center px-2 text-center leading-tight"
              >
                <span className="text-[10px] font-bold text-slate-500">
                  {hud.arenaNameAr}
                </span>
                <span className="text-sm font-black text-slate-900">
                  {session2PTally
                    ? `${session2PTally.p1Wins} — ${session2PTally.p2Wins}`
                    : '0 — 0'}
                </span>
              </div>

              <button
                type="button"
                data-testid="hud-mute-btn"
                onPointerDown={stopCanvasPointer}
                onClick={onToggleMute}
                aria-label={muted ? 'تشغيل الصوت' : 'كتم الصوت'}
                className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition active:scale-95 ${
                  muted
                    ? 'bg-rose-50 hover:bg-rose-100'
                    : 'bg-slate-100 hover:bg-slate-200'
                }`}
              >
                <SoundIcon muted={muted} />
              </button>
            </div>

            {pwaUpdateAvailable && onApplyPwaUpdate && (
              <button
                type="button"
                data-testid="hud-update-btn"
                onPointerDown={stopCanvasPointer}
                onClick={onApplyPwaUpdate}
                className="rounded-xl border border-[#007BFF] bg-[#007BFF] px-3 py-1 text-[11px] font-black text-white shadow-md transition hover:brightness-105 active:scale-95"
              >
                تحديث متاح ↻
              </button>
            )}
          </div>

          {/* Physical RIGHT: Player 2 (Arrows) */}
          {(() => {
            const p2 = hud.p2!;
            const p2Theme = resolvePlayerColor(p2.colorId);
            const p2Display = formatConquestDisplayPercent(p2.totalProgress);
            const p2Full = p2.totalProgress >= VICTORY_PERCENT_EPSILON;
            const p2BankedW = Math.max(0, Math.min(100, p2.bankedPercent));
            const p2LiveW = Math.max(0, Math.min(100 - p2BankedW, p2.attemptPercent));
            const p2AllPins = hud.totalPins === 0 || p2.conqueredCount >= hud.totalPins;
            return (
              <div
                dir="rtl"
                data-testid="hud-p2"
                className="pointer-events-auto flex min-w-[205px] flex-col gap-1 rounded-2xl border-2 border-slate-900/15 bg-white/95 px-3 py-2 shadow-md backdrop-blur-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="h-3.5 w-3.5 shrink-0 rounded-sm border border-slate-900/20 shadow-inner"
                      style={{ backgroundColor: p2Theme.fill }}
                    />
                    <span className="max-w-[96px] truncate text-sm font-black text-slate-900">
                      {p2.name}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                      الأسهم
                    </span>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-black ${
                      p2AllPins
                        ? 'bg-[#00D64B]/20 text-[#009E36]'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    <span>
                      {pinTerm}: {p2.conqueredCount}/{hud.totalPins}
                    </span>
                    {p2AllPins && <span aria-hidden="true">✓</span>}
                  </span>
                </div>

                <div>
                  <div className="mb-0.5 flex items-center justify-between gap-2 text-[11px] font-black">
                    <span
                      data-testid="hud-p2-banked-label"
                      className={p2Full ? 'text-[#009E36]' : 'text-slate-800'}
                    >
                      رصيد الفتح: {p2Display}%{p2Full ? ' ✓' : ''}
                    </span>
                    <span className="text-[10px] text-slate-500">
                      {p2.attempts > 0 ? `محاولات: ${p2.attempts + 1}` : ''}
                    </span>
                  </div>
                  <div
                    data-testid="hud-p2-banked-bar"
                    role="progressbar"
                    aria-label={`رصيد فتح ${p2.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={p2Display}
                    className="flex h-2 w-full overflow-hidden rounded-full border border-slate-200 bg-slate-100"
                  >
                    <div
                      className="h-full bg-[#007BFF] transition-[width] duration-150"
                      style={{ width: `${p2BankedW}%` }}
                    />
                    <div
                      className="h-full bg-[#60A5FA] transition-[width] duration-150"
                      style={{ width: `${p2LiveW}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      ) : (
        /* 1P Header (RTL logical layout: start = right, end = left) */
        <div
          dir="rtl"
          className="flex w-full items-start justify-between gap-2"
          data-testid="hud-1p-topbar"
        >
          {/* Start side: Arena Name, Clickable Remaining-Centers Pill + Target Badge, Banked Progress Bar */}
          <div
            ref={popoverAreaRef}
            className="pointer-events-auto relative flex min-w-0 max-w-[calc(100%-146px)] flex-1 flex-col gap-1.5 sm:max-w-[310px]"
          >
            <div className="flex flex-col gap-1.5 rounded-2xl border-2 border-slate-900/15 bg-white/95 px-2.5 py-2 shadow-md backdrop-blur-sm sm:px-3">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="h-3.5 w-3.5 shrink-0 rounded-md border border-slate-900/20"
                    style={{ backgroundColor: resolvePlayerColor(hud.p1.colorId).fill }}
                  />
                  <span className="truncate text-xs font-black text-slate-900 sm:text-sm">
                    {hud.arenaNameAr}
                  </span>
                </div>

                <button
                  type="button"
                  data-testid="hud-centers-counter"
                  onPointerDown={stopCanvasPointer}
                  onClick={() => {
                    if (hud.remainingPins.length > 0) {
                      setPopoverOpen((v) => !v);
                    }
                  }}
                  aria-expanded={popoverOpen}
                  aria-label={`${pinTerm}: ${hud.p1.conqueredCount} من ${hud.totalPins}`}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-black transition sm:text-xs ${
                    hasAllPins
                      ? 'bg-[#00D64B]/20 text-[#009E36]'
                      : 'bg-amber-100 text-amber-900 hover:bg-amber-200 active:scale-95'
                  }`}
                >
                  <span>
                    {pinTerm}: {hud.p1.conqueredCount}/{hud.totalPins}
                  </span>
                  {hud.remainingPins.length > 0 ? (
                    <span aria-hidden="true" className="text-[10px]">
                      ▾
                    </span>
                  ) : (
                    <span aria-hidden="true">✓</span>
                  )}
                </button>
              </div>

              {targetBadgeLabel && (
                <button
                  type="button"
                  data-testid="hud-target-badge"
                  onPointerDown={stopCanvasPointer}
                  onClick={() => setPopoverOpen((v) => !v)}
                  className="inline-flex max-w-full items-center gap-1.5 self-start rounded-lg bg-rose-50 px-2 py-0.5 text-[11px] font-black text-rose-800 ring-1 ring-rose-200 transition hover:bg-rose-100 active:scale-[0.98]"
                >
                  <span className="h-2 w-2 shrink-0 rounded-full bg-[#FF2A3C]" />
                  <span className="truncate">{targetBadgeLabel}</span>
                </button>
              )}

              {/* Clean Two-Segment Banked Conquest Credit Bar */}
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] font-black sm:text-xs">
                  <span
                    data-testid="hud-banked-label"
                    className={hasFullPercent ? 'text-[#009E36]' : 'text-slate-800'}
                  >
                    رصيد الفتح: {displayTotalPercent}%{hasFullPercent ? ' ✓' : ''}
                  </span>
                  <span
                    data-testid="hud-attempt-label"
                    className="text-[10px] font-black text-[#007BFF] sm:text-[11px]"
                  >
                    المحاولة: {displayAttemptPercent}%
                  </span>
                </div>
                <div
                  data-testid="hud-banked-bar"
                  role="progressbar"
                  aria-label="رصيد الفتح"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={displayTotalPercent}
                  className="flex h-2.5 w-full overflow-hidden rounded-full border border-slate-200 bg-slate-100"
                >
                  <div
                    data-testid="hud-banked-segment"
                    className="h-full bg-[#009E36] transition-[width] duration-150"
                    style={{ width: `${bankedBarPct}%` }}
                  />
                  <div
                    data-testid="hud-live-segment"
                    className="h-full bg-[#4ADE80] transition-[width] duration-150"
                    style={{ width: `${liveBarPct}%` }}
                  />
                </div>
              </div>
            </div>

            {renderRemainingCentersPopover('start-0')}
          </div>

          {/* End side: Controls + Compact Top-4 Leaderboard */}
          <div className="pointer-events-auto flex shrink-0 flex-col items-end gap-1.5">
            <div className="flex items-center gap-1.5">
              {showMouseSteerToggle && (
                <button
                  type="button"
                  data-testid="hud-mouse-steer-btn"
                  onPointerDown={stopCanvasPointer}
                  onClick={onToggleMouseSteering}
                  title={
                    mouseSteeringEnabled ? 'التحكم بالماوس مفعّل' : 'التحكم بالماوس متوقف'
                  }
                  aria-label={
                    mouseSteeringEnabled
                      ? 'إيقاف التحكم بالماوس'
                      : 'تفعيل التحكم بالماوس'
                  }
                  className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border-2 shadow-md transition active:scale-95 ${
                    mouseSteeringEnabled
                      ? 'border-slate-900/15 bg-white/95 hover:bg-slate-100'
                      : 'border-rose-200 bg-rose-50/95 hover:bg-rose-100'
                  }`}
                >
                  <MouseIcon enabled={mouseSteeringEnabled} />
                </button>
              )}
              <button
                type="button"
                onPointerDown={stopCanvasPointer}
                onClick={onTogglePause}
                aria-label={isPaused ? 'استئناف اللعب' : 'إيقاف مؤقت'}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border-2 border-slate-900/15 bg-white/95 text-[#0F172A] shadow-md transition hover:bg-slate-100 active:scale-95"
              >
                <PauseIcon paused={isPaused} />
              </button>
              <button
                type="button"
                data-testid="hud-mute-btn"
                onPointerDown={stopCanvasPointer}
                onClick={onToggleMute}
                aria-label={muted ? 'تشغيل الصوت' : 'كتم الصوت'}
                className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border-2 shadow-md transition active:scale-95 ${
                  muted
                    ? 'border-rose-300 bg-rose-50/95 hover:bg-rose-100'
                    : 'border-slate-900/15 bg-white/95 hover:bg-slate-100'
                }`}
              >
                <SoundIcon muted={muted} />
              </button>
            </div>

            {pwaUpdateAvailable && onApplyPwaUpdate && (
              <button
                type="button"
                data-testid="hud-update-btn"
                onPointerDown={stopCanvasPointer}
                onClick={onApplyPwaUpdate}
                className="rounded-xl border border-[#007BFF] bg-[#007BFF] px-2.5 py-1 text-[11px] font-black text-white shadow-md transition hover:brightness-105 active:scale-95"
              >
                تحديث متاح ↻
              </button>
            )}

            {/* Compact Top-4 Leaderboard */}
            <div
              data-testid="hud-leaderboard"
              className="w-[138px] rounded-2xl border-2 border-slate-900/15 bg-white/92 px-2 py-2 shadow-md backdrop-blur-sm sm:w-auto sm:min-w-[148px] sm:px-2.5"
            >
              <ul className="space-y-1">
                {hud.leaderboard.slice(0, 4).map((row, idx) => (
                  <li
                    key={row.id}
                    className={`flex items-center justify-between gap-1.5 rounded-lg px-1.5 py-0.5 text-[11px] sm:gap-2 sm:text-xs ${
                      row.isHuman ? 'bg-amber-100/80 font-black' : 'font-bold'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="w-3.5 text-center text-[10px] text-slate-500">
                        {idx === 0 ? '👑' : idx + 1}
                      </span>
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-sm border border-slate-900/20"
                        style={{ backgroundColor: resolvePlayerColor(row.colorId).fill }}
                      />
                      <span className="truncate text-slate-900">{row.name}</span>
                    </div>
                    <span className="shrink-0 tabular-nums text-slate-700">
                      {row.percent.toFixed(1)}%
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Per-Viewport Floating Respawn Toasts in 2P Split-Screen (absolute, non-blocking) */}
      {mode === '2p' && respawnToasts && (respawnToasts[1] || respawnToasts[2]) && (
        <div
          dir="ltr"
          className="pointer-events-none absolute inset-x-0 top-24 z-20 flex w-full"
        >
          <div className="flex w-1/2 justify-center px-3">
            {respawnToasts[1] && (
              <div
                data-testid="hud-respawn-toast-p1"
                dir="rtl"
                className="rounded-2xl border-2 border-emerald-400 bg-white/95 px-3.5 py-1.5 text-xs font-black text-slate-900 shadow-lg"
              >
                {respawnToasts[1].text}
              </div>
            )}
          </div>
          <div className="flex w-1/2 justify-center px-3">
            {respawnToasts[2] && (
              <div
                data-testid="hud-respawn-toast-p2"
                dir="rtl"
                className="rounded-2xl border-2 border-sky-400 bg-white/95 px-3.5 py-1.5 text-xs font-black text-slate-900 shadow-lg"
              >
                {respawnToasts[2].text}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Celebratory Pin Conquered Toast (non-blocking, top-center) */}
      {toast && (
        <div className="pointer-events-none absolute inset-x-0 top-16 flex justify-center px-4 sm:top-20">
          <div
            data-testid="hud-pin-toast"
            dir="rtl"
            className="rounded-2xl border-2 border-amber-400 bg-white/95 px-4 py-2 text-sm font-black text-slate-900 shadow-lg"
          >
            {toast.text}
          </div>
        </div>
      )}

      {/* Pause Modal Overlay */}
      {isPaused && (
        <div
          dir="rtl"
          className="pointer-events-auto fixed inset-0 z-20 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-xs rounded-3xl border-2 border-slate-900/15 bg-white p-6 text-center shadow-2xl">
            <h2 className="text-2xl font-black text-slate-900">اللعب متوقف مؤقتًا</h2>
            <p className="mt-1 text-sm font-bold text-slate-500">
              اضغط المسافة أو زر الاستئناف للمتابعة
            </p>
            <div className="mt-5 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={onTogglePause}
                className="min-h-[48px] w-full rounded-2xl bg-emerald-500 px-4 py-3 text-base font-black text-white shadow-md transition hover:bg-emerald-600 active:scale-[0.98]"
              >
                استئناف اللعب
              </button>
              <button
                type="button"
                onClick={onExit}
                className="min-h-[48px] w-full rounded-2xl border-2 border-slate-200 bg-slate-50 px-4 py-3 text-base font-black text-slate-700 transition hover:bg-slate-100 active:scale-[0.98]"
              >
                العودة للأطلس
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
