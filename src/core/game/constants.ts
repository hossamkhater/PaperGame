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

export const DEFAULT_GOVERNORATE_VICTORY_PERCENT = 70;
export const DEFAULT_FULL_EGYPT_VICTORY_PERCENT = 75;

export const MIN_OWNED_CELLS_FOR_IN_TERRITORY_RESPAWN = 9;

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
