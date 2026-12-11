import { describe, expect, it } from 'vitest';
import type { ProjectedArenaPin } from './arenaMask';
import {
  computeEdgeWayfinderPlacement,
  getViewportMinimapMetrics,
  resolveActiveTargetPin,
  resolveRemainingPins,
} from './wayfinder';

function makePin(
  id: string,
  nameAr: string,
  worldX: number,
  worldY: number,
  isCapital = false,
): ProjectedArenaPin {
  return {
    id,
    nameAr,
    kind: 'center',
    isCapital,
    lat: 30,
    lng: 31,
    rawGridX: Math.round(worldX / 12),
    rawGridY: Math.round(worldY / 12),
    gridX: Math.round(worldX / 12),
    gridY: Math.round(worldY / 12),
    worldX,
    worldY,
    wallDist: 10,
    snapped: false,
    nudgedDistance: 0,
  };
}

describe('wayfinder — Remaining-Centers Target & Off-Screen Edge Placement', () => {
  const pins: ProjectedArenaPin[] = [
    makePin('pin-a', 'بنها', 400, 400, true),
    makePin('pin-b', 'قليوب', 900, 500, false),
    makePin('pin-c', 'شبين القناطر', 1700, 1600, false),
  ];

  it('resolves nearest unconquered pin when no focusedPinId is set', () => {
    const res = resolveActiveTargetPin({
      pins,
      conqueredPinIds: ['pin-a'],
      focusedPinId: null,
      playerX: 850,
      playerY: 480,
    });

    expect(res.remainingCount).toBe(2);
    expect(res.isFocused).toBe(false);
    expect(res.targetPin?.id).toBe('pin-b');
    expect(res.distancePx).toBeCloseTo(Math.hypot(50, 20), 4);
  });

  it('respects manual focusedPinId override even when a closer unconquered pin exists', () => {
    const res = resolveActiveTargetPin({
      pins,
      conqueredPinIds: [],
      focusedPinId: 'pin-c',
      playerX: 410,
      playerY: 405,
    });

    expect(res.remainingCount).toBe(3);
    expect(res.isFocused).toBe(true);
    expect(res.targetPin?.id).toBe('pin-c');
    expect(res.targetPin?.nameAr).toBe('شبين القناطر');
  });

  it('falls back automatically to nearest remaining pin once focusedPinId is conquered', () => {
    const remainingBefore = resolveRemainingPins(pins, ['pin-c']);
    expect(remainingBefore.map((p) => p.id)).toEqual(['pin-a', 'pin-b']);

    const res = resolveActiveTargetPin({
      pins,
      conqueredPinIds: ['pin-c'],
      focusedPinId: 'pin-c',
      playerX: 420,
      playerY: 410,
    });

    expect(res.remainingCount).toBe(2);
    expect(res.isFocused).toBe(false);
    expect(res.targetPin?.id).toBe('pin-a');
  });

  it('returns null target and 0 remainingCount once all pins are conquered', () => {
    const res = resolveActiveTargetPin({
      pins,
      conqueredPinIds: ['pin-a', 'pin-b', 'pin-c'],
      focusedPinId: 'pin-b',
      playerX: 500,
      playerY: 500,
    });

    expect(res.targetPin).toBeNull();
    expect(res.isFocused).toBe(false);
    expect(res.remainingCount).toBe(0);
    expect(res.distancePx).toBe(0);
  });

  it('marks on-screen pins with isOffScreen = false', () => {
    const vp = { x: 0, y: 0, width: 1280, height: 800 };
    const placement = computeEdgeWayfinderPlacement({
      viewport: vp,
      camX: 900,
      camY: 500,
      zoom: 1,
      targetWorldX: 1020,
      targetWorldY: 540,
      badgeWidth: 96,
      badgeHeight: 30,
    });

    expect(placement.isOffScreen).toBe(false);
  });

  it('clamps off-screen edge wayfinder strictly inside safe viewport insets on mobile and desktop', () => {
    const mobileVp = { x: 0, y: 0, width: 360, height: 740 };
    const minimapMobile = getViewportMinimapMetrics(mobileVp);
    expect(minimapMobile.innerRect.width).toBe(78);

    const badgeW = 92;
    const badgeH = 28;
    const topSafe = 116;
    const edgeMargin = 14;

    const directions: [number, number][] = [
      [3000, 0], // far east
      [-3000, 0], // far west
      [0, -3000], // far north
      [0, 3000], // far south
      [-2000, 2000], // far south-west (toward bottom-left minimap!)
    ];

    for (const [dx, dy] of directions) {
      const p = computeEdgeWayfinderPlacement({
        viewport: mobileVp,
        camX: 0,
        camY: 0,
        zoom: 1,
        targetWorldX: dx,
        targetWorldY: dy,
        badgeWidth: badgeW,
        badgeHeight: badgeH,
        topSafeInset: topSafe,
        edgeMargin,
        avoidRect: minimapMobile.exclusionRect,
      });

      expect(p.isOffScreen).toBe(true);
      expect(p.badgeCenterX - badgeW * 0.5).toBeGreaterThanOrEqual(
        mobileVp.x + edgeMargin - 0.01,
      );
      expect(p.badgeCenterX + badgeW * 0.5).toBeLessThanOrEqual(
        mobileVp.x + mobileVp.width - edgeMargin + 0.01,
      );
      expect(p.badgeCenterY - badgeH * 0.5).toBeGreaterThanOrEqual(
        mobileVp.y + topSafe - 0.01,
      );
      expect(p.badgeCenterY + badgeH * 0.5).toBeLessThanOrEqual(
        mobileVp.y + mobileVp.height - edgeMargin + 0.01,
      );

      // Never overlaps bottom-left minimap exclusion zone
      const bLeft = p.badgeCenterX - badgeW * 0.5;
      const bRight = p.badgeCenterX + badgeW * 0.5;
      const bTop = p.badgeCenterY - badgeH * 0.5;
      const bBottom = p.badgeCenterY + badgeH * 0.5;
      const ex = minimapMobile.exclusionRect;
      const overlapsMinimap =
        bLeft < ex.x + ex.width &&
        bRight > ex.x &&
        bTop < ex.y + ex.height &&
        bBottom > ex.y;
      expect(overlapsMinimap).toBe(false);

      // Pointer angle points accurately toward the target world pin
      const expectedAngle = Math.atan2(
        p.pinScreenY - p.badgeCenterY,
        p.pinScreenX - p.badgeCenterX,
      );
      expect(p.angleRad).toBeCloseTo(expectedAngle, 6);
    }
  });

  it('uses desktop minimap dimensions (~108px) inside 2P split viewports cleanly', () => {
    const rightHalfVp = { x: 642, y: 0, width: 638, height: 800 };
    const metrics = getViewportMinimapMetrics(rightHalfVp);

    expect(metrics.innerRect.width).toBe(108);
    expect(metrics.innerRect.x).toBe(642 + 12);
    expect(metrics.innerRect.y).toBe(800 - 108 - 12);
  });

  it('keeps mobile edge wayfinder clear of the top-left leaderboard card', () => {
    const mobileVp = { x: 0, y: 0, width: 360, height: 740 };
    const minimapMobile = getViewportMinimapMetrics(mobileVp);
    const leaderboardRect = { x: 0, y: 0, width: 156, height: 210 };
    const topRightCardRect = { x: 138, y: 0, width: 222, height: 136 };

    const badgeW = 92;
    const badgeH = 28;
    const placement = computeEdgeWayfinderPlacement({
      viewport: mobileVp,
      camX: 0,
      camY: 0,
      zoom: 1,
      targetWorldX: -90,
      targetWorldY: -900,
      badgeWidth: badgeW,
      badgeHeight: badgeH,
      topSafeInset: 136,
      edgeMargin: 14,
      avoidRects: [minimapMobile.exclusionRect, leaderboardRect, topRightCardRect],
    });

    expect(placement.isOffScreen).toBe(true);
    const bLeft = placement.badgeCenterX - badgeW * 0.5;
    const bRight = placement.badgeCenterX + badgeW * 0.5;
    const bTop = placement.badgeCenterY - badgeH * 0.5;
    const bBottom = placement.badgeCenterY + badgeH * 0.5;
    const overlapsLeaderboard =
      bLeft < leaderboardRect.x + leaderboardRect.width &&
      bRight > leaderboardRect.x &&
      bTop < leaderboardRect.y + leaderboardRect.height &&
      bBottom > leaderboardRect.y;
    expect(overlapsLeaderboard).toBe(false);
  });
});
