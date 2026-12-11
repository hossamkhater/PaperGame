import type { DailyProfileStats } from '../storage/profileStore';
import type { ProgressState } from '../storage/progressStore';

export const SCORE_WEIGHTS = {
  governorateCompleted: 100,
  centerConquered: 10,
  starEarned: 25,
  fullEgyptCompleted: 500,
  fullEgyptCapitalConquered: 10,
} as const;

export interface ProfileScoreStats {
  completedGovs: number;
  conqueredCenters: number;
  totalStars: number;
  fullEgyptCompleted: boolean;
  fullEgyptCapitals: number;
  totalAttempts: number;
  totalScore: number;
}

export interface LeaderboardComparableEntry {
  score: number;
  completedGovs: number;
  conqueredCenters: number;
  totalAttempts: number;
}

/**
 * Pure deterministic scoring metrics for a player's progress snapshot.
 * Rewards governorate completions (100), conquered centers (10), stars (25, up to 84
 * across 27 governorates + Full Egypt), Full Egypt completion (500), and Full Egypt capitals (10).
 */
export function computeProfileStats(progress: ProgressState): ProfileScoreStats {
  let completedGovs = 0;
  let totalStars = 0;
  let totalAttempts = 0;

  for (const stats of Object.values(progress.governorateStats)) {
    if (stats.completed) {
      completedGovs += 1;
    }
    const clampedStars = Math.max(0, Math.min(3, Math.floor(stats.stars || 0)));
    totalStars += clampedStars;
    totalAttempts += Math.max(0, Math.floor(stats.attempts || 0));
  }

  let conqueredCenters = 0;
  for (const centerIds of Object.values(progress.conqueredCentersByGov)) {
    conqueredCenters += new Set(centerIds).size;
  }

  const fullEgyptCompleted = Boolean(progress.fullEgyptStats.completed);
  const fullEgyptStars = Math.max(0, Math.min(3, Math.floor(progress.fullEgyptStats.stars || 0)));
  totalStars += fullEgyptStars;
  totalAttempts += Math.max(0, Math.floor(progress.fullEgyptStats.attempts || 0));

  const fullEgyptCapitals = new Set(progress.fullEgyptStats.conqueredCapitalIds).size;

  const totalScore =
    completedGovs * SCORE_WEIGHTS.governorateCompleted +
    conqueredCenters * SCORE_WEIGHTS.centerConquered +
    totalStars * SCORE_WEIGHTS.starEarned +
    (fullEgyptCompleted ? SCORE_WEIGHTS.fullEgyptCompleted : 0) +
    fullEgyptCapitals * SCORE_WEIGHTS.fullEgyptCapitalConquered;

  return {
    completedGovs,
    conqueredCenters,
    totalStars,
    fullEgyptCompleted,
    fullEgyptCapitals,
    totalAttempts,
    totalScore,
  };
}

/**
 * Pure deterministic Cairo daily score calculation.
 */
export function computeDailyScore(
  dailyStats: Pick<DailyProfileStats, 'govsCompleted' | 'centersConquered' | 'starsEarned'>
): number {
  const govs = Math.max(0, Math.floor(dailyStats.govsCompleted || 0));
  const centers = Math.max(0, Math.floor(dailyStats.centersConquered || 0));
  const stars = Math.max(0, Math.floor(dailyStats.starsEarned || 0));
  return (
    govs * SCORE_WEIGHTS.governorateCompleted +
    centers * SCORE_WEIGHTS.centerConquered +
    stars * SCORE_WEIGHTS.starEarned
  );
}

/**
 * Exact leaderboard comparator:
 * 1. score DESC
 * 2. completedGovs DESC
 * 3. conqueredCenters DESC
 * 4. totalAttempts ASC (fewer attempts wins ties)
 */
export function compareLeaderboardEntries(
  a: LeaderboardComparableEntry,
  b: LeaderboardComparableEntry
): number {
  if (b.score !== a.score) return b.score - a.score;
  if (b.completedGovs !== a.completedGovs) return b.completedGovs - a.completedGovs;
  if (b.conqueredCenters !== a.conqueredCenters) return b.conqueredCenters - a.conqueredCenters;
  return a.totalAttempts - b.totalAttempts;
}
