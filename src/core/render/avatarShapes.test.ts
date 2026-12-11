import { describe, expect, it } from 'vitest';
import { createMemoryStorage, type StorageLike } from '../storage/progressStore';
import {
  AVATAR_SHAPES,
  AVATAR_SHAPE_IDS,
  AVATAR_SHAPE_STORAGE_KEY,
  DEFAULT_AVATAR_SHAPE_PREFS,
  getRegularPolygonVertices,
  getStarBadgeVertices,
  loadAvatarShapePrefs,
  pickBotAvatarShape,
  resolveAvatarShape,
  saveAvatarShapePrefs,
} from './avatarShapes';

describe('avatarShapes — Distinct Kid-Friendly Avatar Shapes', () => {
  it('defines at least 5 distinct shapes with Arabic labels and safe fallback', () => {
    expect(AVATAR_SHAPE_IDS.length).toBeGreaterThanOrEqual(5);
    for (const id of AVATAR_SHAPE_IDS) {
      const def = AVATAR_SHAPES[id];
      expect(def).toBeDefined();
      expect(def.id).toBe(id);
      expect(def.nameAr.trim().length).toBeGreaterThan(0);
      expect(/[A-Za-z]/.test(def.nameAr)).toBe(false);
    }
    expect(resolveAvatarShape('hexagon')).toBe('hexagon');
    expect(resolveAvatarShape('unknown_shape')).toBe('rounded_square');
    expect(resolveAvatarShape(undefined)).toBe('rounded_square');
  });

  it('assigns varied bot shapes that avoid human player shapes first', () => {
    const humanShapes = ['rounded_square'] as const;
    const assigned = Array.from({ length: 5 }, (_, i) =>
      pickBotAvatarShape(i, humanShapes),
    );
    expect(new Set(assigned).size).toBe(5);
    for (const shape of assigned) {
      expect(shape).not.toBe('rounded_square');
    }
  });

  it('generates finite polygon and star-badge vertices cleanly in Node', () => {
    const hex = getRegularPolygonVertices(6, 12);
    expect(hex).toHaveLength(6);
    for (const v of hex) {
      expect(Number.isFinite(v.x)).toBe(true);
      expect(Number.isFinite(v.y)).toBe(true);
      expect(Math.hypot(v.x, v.y)).toBeCloseTo(12, 4);
    }

    const star = getStarBadgeVertices(8, 14, 10);
    expect(star).toHaveLength(16);
    for (let i = 0; i < star.length; i++) {
      const expectedR = i % 2 === 0 ? 14 : 10;
      expect(Math.hypot(star[i].x, star[i].y)).toBeCloseTo(expectedR, 4);
    }
  });

  it('persists avatar shape preferences and recovers cleanly from invalid/broken storage', () => {
    const mem = createMemoryStorage();
    expect(loadAvatarShapePrefs(mem)).toEqual(DEFAULT_AVATAR_SHAPE_PREFS);

    saveAvatarShapePrefs(
      { player1Shape: 'star_badge', player2Shape: 'hexagon' },
      mem,
    );
    expect(loadAvatarShapePrefs(mem)).toEqual({
      player1Shape: 'star_badge',
      player2Shape: 'hexagon',
    });

    mem.setItem(AVATAR_SHAPE_STORAGE_KEY, '{corrupt json');
    expect(loadAvatarShapePrefs(mem)).toEqual(DEFAULT_AVATAR_SHAPE_PREFS);

    const throwingStorage: StorageLike = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('blocked');
      },
      removeItem() {
        throw new Error('blocked');
      },
    };
    expect(() =>
      saveAvatarShapePrefs(
        { player1Shape: 'pill', player2Shape: 'diamond' },
        throwingStorage,
      ),
    ).not.toThrow();
    expect(loadAvatarShapePrefs(throwingStorage)).toEqual(DEFAULT_AVATAR_SHAPE_PREFS);
  });
});
