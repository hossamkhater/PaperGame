import { useEffect, useState } from 'react';
import { playUiTap } from '../core/audio/sfx';
import {
  formatConquestDisplayPercent,
  VICTORY_PERCENT_EPSILON,
} from '../core/game/constants';
import type {
  EliminationReason,
  GameMode,
  MatchPhase,
  PlayerSlot,
  VictoryType,
} from '../core/game/types';
import { resolvePlayerColor } from '../core/render/palette';
import { getEliminationReasonLabelAr, type Session2PTally } from './MatchHud';

export interface EndMatchSummary {
  phase: Extract<MatchPhase, 'VICTORY' | 'GAME_OVER' | 'ROUND_OVER'>;
  arenaId: string;
  arenaNameAr: string;
  isFullEgypt: boolean;
  mode: GameMode;
  stars: 1 | 2 | 3 | null;
  winnerSlot: PlayerSlot | null;
  isDraw?: boolean;
  p1Name: string;
  p1ColorId: string;
  p1Percent: number;
  p1TotalProgress?: number;
  p1ConqueredNames: string[];
  p1ConqueredPinIds: string[];
  /** 1P banked credit BEFORE this attempt */
  initialBankedPercent: number;
  /** 1P attempt percentage earned during this attempt (pre-clear snapshot on elimination) */
  attemptPercentEarned: number;
  /** 1P combined banked total after this attempt (0..100) */
  newBankedTotalPercent: number;
  /** Total attempts used for this arena after this attempt */
  totalAttempts: number;
  /** ONLY pins newly conquered during THIS attempt */
  attemptNewPinNames: string[];
  attemptNewPinIds: string[];
  isCompletedReplay?: boolean;
  /** 1P elimination reason for the attempt summary card */
  eliminationReason?: EliminationReason | null;
  /** 1P peak single-attempt percentage reached during this attempt */
  attemptPeakPercent: number;
  /** 1P victory source (null for non-victory / 2P) */
  victoryType: VictoryType | null;
  /** 1P flag indicating replay of an already-conquered map */
  wasAlreadyConquered?: boolean;
  p2Name?: string;
  p2ColorId?: string;
  p2Percent?: number;
  p2TotalProgress?: number;
  p2ConqueredNames?: string[];
  p2ConqueredPinIds?: string[];
  totalPins: number;
}

export interface EndMatchOverlayProps {
  summary: EndMatchSummary;
  session2PTally?: Session2PTally;
  nextGovernorate?: { id: string; nameAr: string } | null;
  onNextGovernorate?: (govId: string) => void;
  onRematch: () => void;
  onExit: () => void;
  onOpenLeaderboard?: () => void;
}

const ACCIDENTAL_SKIP_COOLDOWN_MS = 600;

export default function EndMatchOverlay({
  summary,
  session2PTally,
  nextGovernorate,
  onNextGovernorate,
  onRematch,
  onExit,
  onOpenLeaderboard,
}: EndMatchOverlayProps) {
  const [canQuickRestart, setCanQuickRestart] = useState(false);

  useEffect(() => {
    setCanQuickRestart(false);
    const timer = window.setTimeout(() => {
      setCanQuickRestart(true);
    }, ACCIDENTAL_SKIP_COOLDOWN_MS);
    return () => window.clearTimeout(timer);
  }, [summary]);

  useEffect(() => {
    if (!canQuickRestart) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          (active as HTMLElement).isContentEditable)
      ) {
        return;
      }
      if (e.repeat) return;
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        onRematch();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canQuickRestart, onRematch]);

  const isVictory = summary.phase === 'VICTORY' || summary.victoryType !== null;
  const is2P = summary.mode === '2p' || summary.phase === 'ROUND_OVER';
  const pinTerm = summary.isFullEgypt ? 'العواصم' : 'المراكز';
  const earnedDisplay = formatConquestDisplayPercent(summary.attemptPercentEarned);
  const peakDisplay = formatConquestDisplayPercent(summary.attemptPeakPercent);
  const totalDisplay = isVictory
    ? 100
    : formatConquestDisplayPercent(summary.newBankedTotalPercent);
  const hasFullBanked = isVictory || summary.newBankedTotalPercent >= VICTORY_PERCENT_EPSILON;
  const prevBankedWidth = Math.max(0, Math.min(100, summary.initialBankedPercent));
  const earnedWidth = Math.max(
    0,
    Math.min(100 - prevBankedWidth, summary.attemptPercentEarned),
  );

  let headline = 'انتهت الجولة!';
  if (isVictory) {
    headline = `تم فتح ${summary.arenaNameAr}! 🎉`;
  } else if (is2P) {
    if (summary.isDraw) {
      headline = 'تعادل رائع! كلاكما أتم الفتح في نفس اللحظة 🤝';
    } else if (summary.winnerSlot === 1) {
      headline = `فاز ${summary.p1Name}! 🏆`;
    } else if (summary.winnerSlot === 2 && summary.p2Name) {
      headline = `فاز ${summary.p2Name}! 🏆`;
    } else {
      headline = 'تعادل مثير! 🤝';
    }
  } else {
    headline = summary.attemptPercentEarned > 0 ? 'أحسنت! رصيد جديد 💪' : 'انتهت المحاولة! 💪';
  }

  return (
    <div
      dir="rtl"
      data-testid="end-match-overlay"
      className="fixed inset-0 z-30 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-md rounded-3xl border-2 border-slate-900/15 bg-white p-6 text-center shadow-2xl">
        {/* Top Ribbon / Stars */}
        {isVictory && summary.stars !== null && (
          <div className="mb-2 flex items-center justify-center gap-2 text-4xl">
            {[1, 2, 3].map((n) => (
              <span
                key={n}
                className={
                  n <= summary.stars!
                    ? 'text-amber-400 drop-shadow-sm'
                    : 'text-slate-200'
                }
              >
                ★
              </span>
            ))}
          </div>
        )}

        <h2 className="text-2xl font-black text-slate-900 sm:text-3xl">{headline}</h2>
        <p className="mt-1 text-sm font-bold text-slate-500">{summary.arenaNameAr}</p>
        {!isVictory && !is2P && summary.eliminationReason && (
          <div
            data-testid="attempt-elimination-reason"
            className="mt-2 inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-black text-rose-700"
          >
            {getEliminationReasonLabelAr(summary.eliminationReason)}
          </div>
        )}

        {/* Stats Card */}
        {is2P && summary.p2Name ? (
          <div className="mt-4 space-y-3">
            {session2PTally && (
              <div
                dir="ltr"
                className="inline-flex items-center gap-3 rounded-2xl bg-amber-50 px-4 py-1.5 text-base font-black text-amber-900"
              >
                <span>{session2PTally.p1Wins}</span>
                <span className="text-amber-400">—</span>
                <span>{session2PTally.p2Wins}</span>
              </div>
            )}

            <div dir="ltr" className="grid grid-cols-2 gap-2.5">
              {/* P1 Card (Physical LEFT) */}
              <div
                dir="rtl"
                className={`rounded-2xl border-2 p-3 text-right ${
                  summary.winnerSlot === 1
                    ? 'border-amber-400 bg-amber-50/70'
                    : 'border-slate-200 bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className="h-3.5 w-3.5 rounded-sm"
                    style={{ backgroundColor: resolvePlayerColor(summary.p1ColorId).fill }}
                  />
                  <span className="font-black text-slate-900">{summary.p1Name}</span>
                </div>
                <div className="mt-1 text-lg font-black text-slate-800">
                  رصيد الفتح:{' '}
                  {formatConquestDisplayPercent(
                    summary.p1TotalProgress ?? summary.p1Percent,
                  )}
                  %
                </div>
                <div className="text-xs font-bold text-slate-600">
                  {pinTerm}: {summary.p1ConqueredNames.length}/{summary.totalPins}
                </div>
              </div>

              {/* P2 Card (Physical RIGHT) */}
              <div
                dir="rtl"
                className={`rounded-2xl border-2 p-3 text-right ${
                  summary.winnerSlot === 2
                    ? 'border-amber-400 bg-amber-50/70'
                    : 'border-slate-200 bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className="h-3.5 w-3.5 rounded-sm"
                    style={{
                      backgroundColor: resolvePlayerColor(summary.p2ColorId ?? 'blue').fill,
                    }}
                  />
                  <span className="font-black text-slate-900">{summary.p2Name}</span>
                </div>
                <div className="mt-1 text-lg font-black text-slate-800">
                  رصيد الفتح:{' '}
                  {formatConquestDisplayPercent(
                    summary.p2TotalProgress ?? summary.p2Percent ?? 0,
                  )}
                  %
                </div>
                <div className="text-xs font-bold text-slate-600">
                  {pinTerm}: {(summary.p2ConqueredNames ?? []).length}/{summary.totalPins}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            {/* Two-Segment Banked Summary Bar */}
            <div className="rounded-2xl border-2 border-slate-100 bg-slate-50/90 p-3 text-right">
              <div className="flex items-center justify-between gap-2 text-xs font-black">
                <span
                  data-testid="attempt-earned-percent"
                  className="rounded-lg bg-[#007BFF]/15 px-2 py-0.5 text-[#0055B8]"
                >
                  +{earnedDisplay}% هذه المحاولة
                </span>
                <span
                  data-testid="attempt-total-percent"
                  className={hasFullBanked ? 'text-[#009E36]' : 'text-slate-900'}
                >
                  الإجمالي: {totalDisplay}%{hasFullBanked ? ' ✓' : ''}
                </span>
              </div>
              <div
                data-testid="attempt-peak-percent"
                className="mt-1.5 text-[11px] font-black text-slate-600"
              >
                أعلى مساحة في المحاولة: {peakDisplay}%
              </div>
              <div className="mt-2 flex h-3 w-full overflow-hidden rounded-full border border-slate-200 bg-white">
                <div
                  className="h-full bg-[#009E36]"
                  style={{ width: `${isVictory ? 100 : prevBankedWidth}%` }}
                />
                {!isVictory && (
                  <div
                    className="h-full bg-[#4ADE80]"
                    style={{ width: `${earnedWidth}%` }}
                  />
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-2xl bg-sky-50 p-3">
                <div className="text-xs font-bold text-sky-700">المحاولات</div>
                <div className="mt-0.5 text-2xl font-black text-sky-950">
                  {summary.totalAttempts}
                </div>
              </div>
              <div className="rounded-2xl bg-amber-50 p-3">
                <div className="text-xs font-bold text-amber-700">
                  {summary.isFullEgypt ? 'العواصم المفتوحة' : 'المراكز المفتوحة'}
                </div>
                <div className="mt-0.5 text-2xl font-black text-amber-950">
                  {summary.p1ConqueredPinIds.length}/{summary.totalPins}
                  {summary.p1ConqueredPinIds.length >= summary.totalPins ? ' ✓' : ''}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Newly Conquered Centers in THIS Attempt Only (1P) or Round Pins (2P) */}
        {!is2P && summary.attemptNewPinNames.length > 0 && (
          <div data-testid="attempt-new-pins" className="mt-3 text-right">
            <div className="mb-1.5 text-xs font-bold text-slate-500">
              {summary.isFullEgypt
                ? `عواصم جديدة في هذه المحاولة (${summary.attemptNewPinNames.length}):`
                : `مراكز جديدة في هذه المحاولة (${summary.attemptNewPinNames.length}):`}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {summary.attemptNewPinNames.slice(0, 8).map((name) => (
                <span
                  key={name}
                  className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-900"
                >
                  ✓ {name}
                </span>
              ))}
              {summary.attemptNewPinNames.length > 8 && (
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-600">
                  +{summary.attemptNewPinNames.length - 8}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Actions */}
        {!is2P && isVictory && nextGovernorate && onNextGovernorate && (
          <button
            type="button"
            data-testid="next-governorate-button"
            onClick={() => {
              playUiTap();
              onNextGovernorate(nextGovernorate.id);
            }}
            className="mt-5 min-h-[48px] w-full rounded-2xl bg-[#007BFF] px-4 py-3 text-base font-black text-white shadow-md transition hover:brightness-105 active:scale-[0.98]"
          >
            التالي: {nextGovernorate.nameAr} ←
          </button>
        )}
        <div className={`${!is2P && isVictory && nextGovernorate && onNextGovernorate ? 'mt-2.5' : 'mt-6'} flex gap-2.5`}>
          <button
            type="button"
            data-testid="rematch-button"
            disabled={!canQuickRestart}
            onClick={onRematch}
            className="min-h-[48px] flex-1 rounded-2xl bg-emerald-500 px-4 py-3 text-base font-black text-white shadow-md transition hover:bg-emerald-600 active:scale-[0.98] disabled:opacity-60"
          >
            {is2P ? 'جولة جديدة' : isVictory ? 'إعادة اللعب' : 'محاولة جديدة'}
          </button>
          <button
            type="button"
            data-testid="exit-atlas-button"
            onClick={onExit}
            className="min-h-[48px] flex-1 rounded-2xl border-2 border-slate-200 bg-slate-50 px-4 py-3 text-base font-black text-slate-700 transition hover:bg-slate-100 active:scale-[0.98]"
          >
            العودة للأطلس
          </button>
        </div>
        {onOpenLeaderboard && (
          <button
            type="button"
            data-testid="end-leaderboard-button"
            onClick={() => {
              playUiTap();
              onOpenLeaderboard();
            }}
            className="mt-2.5 min-h-[44px] w-full rounded-2xl border-2 border-amber-300 bg-amber-50 px-4 py-2 text-sm font-black text-amber-900 transition hover:bg-amber-100 active:scale-[0.99]"
          >
            لوحة المتصدرين 🏆
          </button>
        )}
      </div>
    </div>
  );
}
