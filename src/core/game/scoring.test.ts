import { describe, expect, it } from 'vitest';
import { createDefaultProgressState } from '../storage/progressStore';
import {
  compareLeaderboardEntries,
  computeDailyScore,
  computeProfileStats,
  SCORE_WEIGHTS,
} from './scoring';

describe('scoring engine', () => {
  it('returns zero stats for a fresh progress snapshot', () => {
    const fresh = createDefaultProgressState();
    const result = computeProfileStats(fresh);
    expect(result).toEqual({
      completedGovs: 0,
      conqueredCenters: 0,
      totalStars: 0,
      fullEgyptCompleted: false,
      fullEgyptCapitals: 0,
      totalAttempts: 0,
      totalScore: 0,
    });
  });

  it('computes deterministic score using exact weights (100/10/25/500/10) and sums stars/attempts cleanly', () => {
    const state = createDefaultProgressState();
    state.governorateStats['EG-16'] = {
      bankedPercent: 100,
      attempts: 2,
      bestPercent: 100,
      stars: 3,
      completed: true,
    };
    state.governorateStats['EG-14'] = {
      bankedPercent: 45,
      attempts: 1,
      bestPercent: 45,
      stars: 0,
      completed: false,
    };
    state.conqueredCentersByGov['EG-16'] = ['c1', 'c2', 'c2', 'c3']; // deduplicated -> 3
    state.conqueredCentersByGov['EG-14'] = ['c4']; // +1 = 4
    state.fullEgyptStats = {
      bankedPercent: 100,
      attempts: 3,
      bestPercent: 100,
      stars: 2,
      completed: true,
      conqueredCapitalIds: ['EG-14', 'EG-16'],
    };

    const result = computeProfileStats(state);
    // totalStars = 3 (EG-16) + 2 (Full Egypt) = 5; totalAttempts = 2 + 1 + 3 = 6
    const expected =
      1 * SCORE_WEIGHTS.governorateCompleted +
      4 * SCORE_WEIGHTS.centerConquered +
      5 * SCORE_WEIGHTS.starEarned +
      SCORE_WEIGHTS.fullEgyptCompleted +
      2 * SCORE_WEIGHTS.fullEgyptCapitalConquered;

    expect(result.completedGovs).toBe(1);
    expect(result.conqueredCenters).toBe(4);
    expect(result.totalStars).toBe(5);
    expect(result.fullEgyptCompleted).toBe(true);
    expect(result.fullEgyptCapitals).toBe(2);
    expect(result.totalAttempts).toBe(6);
    expect(result.totalScore).toBe(expected);
    expect(expected).toBe(100 + 40 + 125 + 500 + 20);
  });

  it('supports up to 84 total stars across 27 governorates plus Full Egypt', () => {
    const state = createDefaultProgressState();
    for (let i = 1; i <= 27; i += 1) {
      const id = `EG-${String(i).padStart(2, '0')}`;
      state.governorateStats[id] = {
        bankedPercent: 100,
        attempts: 1,
        bestPercent: 100,
        stars: 3,
        completed: true,
      };
    }
    state.fullEgyptStats.stars = 3;
    state.fullEgyptStats.completed = true;
    const result = computeProfileStats(state);
    expect(result.totalStars).toBe(84);
  });

  it('computes daily score deterministically', () => {
    expect(
      computeDailyScore({
        govsCompleted: 2,
        centersConquered: 7,
        starsEarned: 5,
      })
    ).toBe(2 * 100 + 7 * 10 + 5 * 25);
  });

  it('breaks ties cleanly via score DESC -> completedGovs DESC -> conqueredCenters DESC -> totalAttempts ASC', () => {
    const higherScore = { score: 500, completedGovs: 1, conqueredCenters: 5, totalAttempts: 10 };
    const lowerScore = { score: 400, completedGovs: 3, conqueredCenters: 10, totalAttempts: 1 };
    expect(compareLeaderboardEntries(higherScore, lowerScore)).toBeLessThan(0);

    const moreGovs = { score: 500, completedGovs: 2, conqueredCenters: 4, totalAttempts: 9 };
    const fewerGovs = { score: 500, completedGovs: 1, conqueredCenters: 15, totalAttempts: 2 };
    expect(compareLeaderboardEntries(moreGovs, fewerGovs)).toBeLessThan(0);

    const moreCenters = { score: 500, completedGovs: 2, conqueredCenters: 8, totalAttempts: 9 };
    const fewerCenters = { score: 500, completedGovs: 2, conqueredCenters: 6, totalAttempts: 2 };
    expect(compareLeaderboardEntries(moreCenters, fewerCenters)).toBeLessThan(0);

    const fewerAttempts = { score: 500, completedGovs: 2, conqueredCenters: 8, totalAttempts: 3 };
    const moreAttempts = { score: 500, completedGovs: 2, conqueredCenters: 8, totalAttempts: 7 };
    expect(compareLeaderboardEntries(fewerAttempts, moreAttempts)).toBeLessThan(0);
    expect(compareLeaderboardEntries(moreAttempts, fewerAttempts)).toBeGreaterThan(0);
  });
});
