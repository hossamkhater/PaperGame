import { BOT_COLOR_PRIORITY } from '../render/palette';
import type { BotDifficultyTuning, Difficulty } from './types';

export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DT = 0.05;

export const HEAD_RADIUS_CELLS = 0.45;
export const STARTING_BASE_RADIUS_CELLS = 2;

/** Minimum cell safety buffer kept between bot spawn centers and human-owned territory / active trails. */
export const BOT_HUMAN_TERRITORY_BUFFER_CELLS = STARTING_BASE_RADIUS_CELLS + 2;

/** Identical max speed (cells/sec) for ALL entities (humans and bots) for fairness. */
export const BASE_SPEED_CELLS_PER_SEC = 8.2;

/** Snappy, consistent human steering rate across all difficulties (degrees/sec). */
export const HUMAN_TURN_RATE_DEG = 310;

/** Grace window applied to deduplicated consecutive trail cells. */
export const SELF_TRAIL_GRACE_CELLS = 4;

export const BOT_RESPAWN_DELAY_SEC = 3.0;
export const BOT_RESPAWN_RETRY_DELAY_SEC = 1.0;
export const BOT_RESPAWN_PAUSE_PERCENT = 85;

export const ROUND_OVER_DELAY_SEC = 0.6;
export const RESPAWN_INVULN_SEC = 2.0;

/** Floating-point epsilon so >= 99.95% counts as 100% for both victory and HUD display. */
export const VICTORY_PERCENT_EPSILON = 99.95;

export const DEFAULT_GOVERNORATE_VICTORY_PERCENT = 70;
export const DEFAULT_FULL_EGYPT_VICTORY_PERCENT = 75;

/**
 * Exact 0% -> 100% live attempt percentage based on net area gained above the starting base.
 * Owning only the starting base = 0%; owning every playable cell = 100%.
 */
export function computeAttemptPercent(
  ownedCells: number,
  startingBaseCells: number,
  totalPlayableCells: number,
): number {
  const effectivePlayableCells = Math.max(1, totalPlayableCells - startingBaseCells);
  return Math.max(
    0,
    Math.min(100, ((ownedCells - startingBaseCells) / effectivePlayableCells) * 100),
  );
}

/**
 * Formats displayed banked + live total percentage so HUD NEVER shows fake "100%"
 * while rawTotal < VICTORY_PERCENT_EPSILON (99.95).
 */
export function formatConquestDisplayPercent(rawTotal: number): number {
  if (!Number.isFinite(rawTotal) || rawTotal <= 0) return 0;
  return rawTotal >= VICTORY_PERCENT_EPSILON ? 100 : Math.floor(rawTotal);
}

/**
 * Computes 1P Victory stars strictly from total attempts used:
 * 3★ if attempts <= 3, 2★ if attempts <= 6, 1★ otherwise.
 */
export function computeAttemptStars(totalAttempts: number): 1 | 2 | 3 {
  if (totalAttempts <= 3) return 3;
  if (totalAttempts <= 6) return 2;
  return 1;
}

export const BOT_TUNING: Record<Difficulty, BotDifficultyTuning> = {
  easy: {
    turnRateDeg: 220,
    reactionDelaySec: 0.35,
    minLoopCells: 9,
    maxLoopCells: 16,
    aggression: 0.1,
    cutScanRadiusCells: 6,
    curveRateRadPerSec: 0.9,
  },
  medium: {
    turnRateDeg: 285,
    reactionDelaySec: 0.2,
    minLoopCells: 14,
    maxLoopCells: 26,
    aggression: 0.42,
    cutScanRadiusCells: 12,
    curveRateRadPerSec: 0.72,
  },
  hard: {
    turnRateDeg: 345,
    reactionDelaySec: 0.1,
    minLoopCells: 18,
    maxLoopCells: 34,
    aggression: 0.85,
    cutScanRadiusCells: 20,
    curveRateRadPerSec: 0.6,
  },
};

export const BOT_ARABIC_NAMES = [
  'نجم',
  'صقر',
  'برق',
  'موجة',
  'شمس',
  'قمر',
  'فهد',
  'نسر',
  'رعد',
  'شهاب',
  'سهم',
  'ريح',
] as const;

export const DEFAULT_COLOR_PALETTE = BOT_COLOR_PRIORITY;
