export interface ContourPoint {
  x: number;
  y: number;
}

export interface GridScanBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Pure TypeScript Marching Squares + Chaikin corner-cutting contour extractor.
 * Safe to run in Node / Vitest with zero DOM or Canvas dependencies.
 *
 * Uses integer half-cell coordinates for exact directed half-edge stitching
 * (4-connected consistent saddle disambiguation + 1-cell padded false border),
 * ensuring every contour and interior hole forms a clean closed loop.
 */
export function extractSmoothLoops(
  grid: Uint8Array,
  width: number,
  height: number,
  cellSize: number,
  predicate: (cellValue: number, index: number) => boolean,
  bounds?: GridScanBounds,
  smoothPasses = 2,
): ContourPoint[][] {
  if (width <= 0 || height <= 0 || grid.length < width * height) {
    return [];
  }

  const minX = bounds ? Math.max(0, Math.floor(bounds.minX)) : 0;
  const minY = bounds ? Math.max(0, Math.floor(bounds.minY)) : 0;
  const maxX = bounds ? Math.min(width - 1, Math.floor(bounds.maxX)) : width - 1;
  const maxY = bounds ? Math.min(height - 1, Math.floor(bounds.maxY)) : height - 1;

  if (minX > maxX || minY > maxY) {
    return [];
  }

  // Padded boolean sampler: anything outside [minX..maxX] x [minY..maxY] (and outside grid) is false
  const sample = (gx: number, gy: number): boolean => {
    if (gx < minX || gx > maxX || gy < minY || gy > maxY) {
      return false;
    }
    const idx = gy * width + gx;
    return predicate(grid[idx], idx);
  };

  // Integer half-cell coordinate key: hx in [0 .. 2*width + 2], hy in [0 .. 2*height + 2]
  // Offset by +2 so even x = -1 produces strictly non-negative hx >= 1.
  const stride = (width + 3) * 2;
  const encodeKey = (hx: number, hy: number): number => (hy + 2) * stride + (hx + 2);

  // Directed half-edge map: every edge midpoint has exact in-degree = 1 and out-degree = 1
  const nextEdge = new Map<number, number>();
  const addEdge = (x0: number, y0: number, x1: number, y1: number): void => {
    nextEdge.set(encodeKey(x0, y0), encodeKey(x1, y1));
  };

  // Scan 2x2 dual cells from (minX - 1 .. maxX) x (minY - 1 .. maxY)
  for (let y = minY - 1; y <= maxY; y++) {
    const ty = 2 * y + 1;
    const my = 2 * y + 2;
    const by = 2 * y + 3;

    for (let x = minX - 1; x <= maxX; x++) {
      const tl = sample(x, y);
      const tr = sample(x + 1, y);
      const br = sample(x + 1, y + 1);
      const bl = sample(x, y + 1);

      const mask = (tl ? 8 : 0) | (tr ? 4 : 0) | (br ? 2 : 0) | (bl ? 1 : 0);
      if (mask === 0 || mask === 15) continue;

      const lx = 2 * x + 1;
      const mx = 2 * x + 2;
      const rx = 2 * x + 3;

      // Edge midpoints:
      // T = (mx, ty), R = (rx, my), B = (mx, by), L = (lx, my)
      // Winding keeps SOLID (true) on the right in screen Y-down coordinates.
      switch (mask) {
        case 1: // bl
          addEdge(lx, my, mx, by); // L -> B
          break;
        case 2: // br
          addEdge(mx, by, rx, my); // B -> R
          break;
        case 3: // bl, br
          addEdge(lx, my, rx, my); // L -> R
          break;
        case 4: // tr
          addEdge(rx, my, mx, ty); // R -> T
          break;
        case 5: // tr, bl (saddle, 4-connected consistent: center = false)
          addEdge(rx, my, mx, ty); // R -> T
          addEdge(lx, my, mx, by); // L -> B
          break;
        case 6: // tr, br
          addEdge(mx, by, mx, ty); // B -> T
          break;
        case 7: // tr, br, bl
          addEdge(lx, my, mx, ty); // L -> T
          break;
        case 8: // tl
          addEdge(mx, ty, lx, my); // T -> L
          break;
        case 9: // tl, bl
          addEdge(mx, ty, mx, by); // T -> B
          break;
        case 10: // tl, br (saddle, 4-connected consistent: center = false)
          addEdge(mx, ty, lx, my); // T -> L
          addEdge(mx, by, rx, my); // B -> R
          break;
        case 11: // tl, br, bl
          addEdge(mx, ty, rx, my); // T -> R
          break;
        case 12: // tl, tr
          addEdge(rx, my, lx, my); // R -> L
          break;
        case 13: // tl, tr, bl
          addEdge(rx, my, mx, by); // R -> B
          break;
        case 14: // tl, tr, br
          addEdge(mx, by, lx, my); // B -> L
          break;
      }
    }
  }

  if (nextEdge.size === 0) {
    return [];
  }

  // Stitch directed half-edges into closed loops
  const halfScale = cellSize * 0.5;
  const visited = new Set<number>();
  const rawLoops: ContourPoint[][] = [];

  for (const startKey of nextEdge.keys()) {
    if (visited.has(startKey)) continue;

    const loop: ContourPoint[] = [];
    let curr: number | undefined = startKey;

    while (curr !== undefined && !visited.has(curr)) {
      visited.add(curr);
      const encodedX = curr % stride;
      const encodedY = (curr - encodedX) / stride;
      const hx = encodedX - 2;
      const hy = encodedY - 2;
      loop.push({
        x: hx * halfScale,
        y: hy * halfScale,
      });
      curr = nextEdge.get(curr);
    }

    if (loop.length >= 3) {
      rawLoops.push(loop);
    }
  }

  const passes = Math.max(0, Math.floor(smoothPasses));
  if (passes === 0) {
    return rawLoops;
  }

  return rawLoops.map((loop) => chaikinSmoothClosedLoop(loop, passes));
}

function chaikinSmoothClosedLoop(
  points: ContourPoint[],
  passes: number,
): ContourPoint[] {
  let current = points;

  for (let p = 0; p < passes; p++) {
    const n = current.length;
    const next: ContourPoint[] = new Array(n * 2);
    for (let i = 0; i < n; i++) {
      const a = current[i];
      const b = current[(i + 1) % n];
      next[i * 2] = {
        x: a.x * 0.75 + b.x * 0.25,
        y: a.y * 0.75 + b.y * 0.25,
      };
      next[i * 2 + 1] = {
        x: a.x * 0.25 + b.x * 0.75,
        y: a.y * 0.25 + b.y * 0.75,
      };
    }
    current = next;
  }

  return current;
}

/**
 * Browser-only helper converting closed contour loops into a single Path2D.
 * Render with ctx.fill(path, 'evenodd') so interior holes cut out cleanly.
 */
export function loopsToPath2D(loops: readonly (readonly ContourPoint[])[]): Path2D {
  const path = new Path2D();
  for (let l = 0; l < loops.length; l++) {
    const loop = loops[l];
    if (loop.length < 3) continue;
    path.moveTo(loop[0].x, loop[0].y);
    for (let i = 1; i < loop.length; i++) {
      path.lineTo(loop[i].x, loop[i].y);
    }
    path.closePath();
  }
  return path;
}
