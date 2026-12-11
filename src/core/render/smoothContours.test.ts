import { describe, expect, it } from 'vitest';
import { extractSmoothLoops, type ContourPoint } from './smoothContours';

function polygonSignedArea(pts: readonly ContourPoint[]): number {
  let area = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    area += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
  }
  return area * 0.5;
}

function assertAllFinite(loops: readonly (readonly ContourPoint[])[]): void {
  for (const loop of loops) {
    expect(loop.length).toBeGreaterThanOrEqual(3);
    for (const pt of loop) {
      expect(Number.isFinite(pt.x)).toBe(true);
      expect(Number.isFinite(pt.y)).toBe(true);
      expect(Number.isNaN(pt.x)).toBe(false);
      expect(Number.isNaN(pt.y)).toBe(false);
    }
  }
}

describe('smoothContours — Pure Node Marching Squares + Chaikin Smoothing', () => {
  it('returns empty array for an empty mask', () => {
    const grid = new Uint8Array(20 * 20);
    const loops = extractSmoothLoops(grid, 20, 20, 12, (v) => v === 1);
    expect(loops).toEqual([]);
  });

  it('extracts a single smooth closed loop for a solid square', () => {
    const w = 20;
    const h = 20;
    const cs = 12;
    const grid = new Uint8Array(w * h);

    for (let y = 6; y <= 12; y++) {
      for (let x = 6; x <= 12; x++) {
        grid[y * w + x] = 1;
      }
    }

    const loops = extractSmoothLoops(grid, w, h, cs, (v) => v === 1, undefined, 2);
    expect(loops).toHaveLength(1);
    assertAllFinite(loops);

    // 7x7 cells = 49 cells -> expected area roughly ~47-49 * cs^2 after corner rounding
    const area = Math.abs(polygonSignedArea(loops[0]));
    expect(area).toBeGreaterThan(40 * cs * cs);
    expect(area).toBeLessThan(52 * cs * cs);
  });

  it('extracts 2 closed loops (outer boundary + interior hole) for a hollow square', () => {
    const w = 24;
    const h = 24;
    const cs = 12;
    const grid = new Uint8Array(w * h);

    for (let y = 4; y <= 18; y++) {
      for (let x = 4; x <= 18; x++) {
        const isHole = x >= 9 && x <= 13 && y >= 9 && y <= 13;
        if (!isHole) {
          grid[y * w + x] = 2;
        }
      }
    }

    const loops = extractSmoothLoops(grid, w, h, cs, (v) => v === 2, undefined, 2);
    expect(loops).toHaveLength(2);
    assertAllFinite(loops);

    // Opposite winding signs for outer vs interior hole
    const areas = loops.map((l) => polygonSignedArea(l)).sort((a, b) => Math.abs(b) - Math.abs(a));
    expect(Math.sign(areas[0])).toBe(-Math.sign(areas[1]));
    expect(Math.abs(areas[0])).toBeGreaterThan(Math.abs(areas[1]) * 4);
  });

  it('closes cleanly when shape touches all grid edges (1-cell padded false border)', () => {
    const w = 12;
    const h = 12;
    const cs = 10;
    const grid = new Uint8Array(w * h);

    // Touch top-left corner (0,0) and bottom-right corner (11,11)
    for (let y = 0; y <= 3; y++) {
      for (let x = 0; x <= 3; x++) {
        grid[y * w + x] = 3;
      }
    }
    for (let y = 8; y <= 11; y++) {
      for (let x = 8; x <= 11; x++) {
        grid[y * w + x] = 3;
      }
    }

    const loops = extractSmoothLoops(grid, w, h, cs, (v) => v === 3, undefined, 2);
    expect(loops).toHaveLength(2);
    assertAllFinite(loops);

    // All points stay strictly within [0, w*cs] x [0, h*cs]
    for (const loop of loops) {
      for (const pt of loop) {
        expect(pt.x).toBeGreaterThanOrEqual(0);
        expect(pt.x).toBeLessThanOrEqual(w * cs);
        expect(pt.y).toBeGreaterThanOrEqual(0);
        expect(pt.y).toBeLessThanOrEqual(h * cs);
      }
    }
  });

  it('produces identical smooth contours when scanning a tight bounding box vs full grid', () => {
    const w = 60;
    const h = 60;
    const cs = 12;
    const grid = new Uint8Array(w * h);

    // Irregular L-shape inside [20..30] x [25..38]
    for (let y = 25; y <= 38; y++) {
      for (let x = 20; x <= 25; x++) {
        grid[y * w + x] = 5;
      }
    }
    for (let y = 33; y <= 38; y++) {
      for (let x = 25; x <= 30; x++) {
        grid[y * w + x] = 5;
      }
    }

    const fullLoops = extractSmoothLoops(grid, w, h, cs, (v) => v === 5, undefined, 2);
    const boundedLoops = extractSmoothLoops(
      grid,
      w,
      h,
      cs,
      (v) => v === 5,
      { minX: 20, minY: 25, maxX: 30, maxY: 38 },
      2,
    );

    expect(boundedLoops).toEqual(fullLoops);
    assertAllFinite(boundedLoops);
  });

  it('preserves a thin 1-cell-wide strip cleanly without collapsing to an empty loop', () => {
    const w = 24;
    const h = 24;
    const cs = 12;
    const grid = new Uint8Array(w * h);

    // Horizontal 1-cell-thin strip of 8 cells at y = 12, x = 6..13
    for (let x = 6; x <= 13; x++) {
      grid[12 * w + x] = 7;
    }

    const loops = extractSmoothLoops(grid, w, h, cs, (v) => v === 7, undefined, 2);
    expect(loops).toHaveLength(1);
    assertAllFinite(loops);

    const area = Math.abs(polygonSignedArea(loops[0]));
    expect(area).toBeGreaterThan(4 * cs * cs);
  });
});
