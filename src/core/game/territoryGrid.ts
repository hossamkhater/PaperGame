import { NEUTRAL_CELL, WALL_CELL, type ArenaMask } from '../map/arenaMask';

export interface CaptureResult {
  cellsGained: number;
  capturedRivalTrailIds: number[];
  zeroTerritoryEntityIds: number[];
}

export interface OverwriteGuardOptions {
  canOverwrite?: (idx: number, prevOwner: number) => boolean;
  overwriteEpoch?: number;
}

export interface DirtyBounds {
  dirty: boolean;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export class TerritoryGrid {
  readonly width: number;
  readonly height: number;
  readonly totalCells: number;
  readonly totalPlayableCells: number;

  /** 255 = WALL, 0 = NEUTRAL, 1..254 = ownerId */
  readonly grid: Uint8Array;
  /** 0 = none, 1..254 = active exposed trail of entityId */
  readonly trailGrid: Uint8Array;
  /** Read-only distance to nearest WALL from ArenaMask */
  readonly wallDist: Uint8Array;

  // Pre-allocated zero-GC flood-fill buffers
  private readonly visited: Uint8Array;
  private readonly queue: Int32Array;
  private readonly compId: Int32Array;
  private readonly compSize: Int32Array;
  private readonly compTouchesWall: Uint8Array;
  private readonly capturedCompFlag: Uint8Array;
  private readonly entityCounts: Int32Array;
  private readonly capturedRivalFlag: Uint8Array;
  private readonly bresenhamBuf: Int32Array;
  private readonly cellEpoch: Uint32Array;
  private currentEpoch = 0;

  // Dirty tracking for Phase 3 renderer
  dirty = true;
  dirtyMinX = 0;
  dirtyMinY = 0;
  dirtyMaxX: number;
  dirtyMaxY: number;

  constructor(arenaMask: ArenaMask) {
    this.width = arenaMask.width;
    this.height = arenaMask.height;
    this.totalCells = this.width * this.height;
    this.totalPlayableCells = arenaMask.totalPlayableCells;

    this.grid = new Uint8Array(arenaMask.cells);
    this.trailGrid = new Uint8Array(this.totalCells);
    this.wallDist = arenaMask.wallDist;

    this.visited = new Uint8Array(this.totalCells);
    this.queue = new Int32Array(this.totalCells);
    this.compId = new Int32Array(this.totalCells);
    this.compSize = new Int32Array(this.totalCells);
    this.compTouchesWall = new Uint8Array(this.totalCells);
    this.capturedCompFlag = new Uint8Array(this.totalCells);
    this.entityCounts = new Int32Array(256);
    this.capturedRivalFlag = new Uint8Array(256);
    this.bresenhamBuf = new Int32Array(this.width + this.height + 4);
    this.cellEpoch = new Uint32Array(this.totalCells);

    this.dirtyMaxX = this.width - 1;
    this.dirtyMaxY = this.height - 1;
    this.recountAll();
  }

  cellIndex(cx: number, cy: number): number {
    return cy * this.width + cx;
  }

  inBounds(cx: number, cy: number): boolean {
    return cx >= 0 && cx < this.width && cy >= 0 && cy < this.height;
  }

  getOwnedCount(entityId: number): number {
    return this.entityCounts[entityId] ?? 0;
  }

  nextOverwriteEpoch(): number {
    this.currentEpoch++;
    if (this.currentEpoch >= 0xffffffff) {
      this.cellEpoch.fill(0);
      this.currentEpoch = 1;
    }
    return this.currentEpoch;
  }

  wasOverwrittenInEpoch(idx: number, epoch: number): boolean {
    return epoch > 0 && this.cellEpoch[idx] === epoch;
  }

  private markOverwritten(idx: number, epoch: number): void {
    if (epoch > 0) {
      this.cellEpoch[idx] = epoch;
    }
  }

  has8WayAdjacentOwner(cellIdx: number, ownerId: number): boolean {
    const cx = cellIdx % this.width;
    const cy = (cellIdx - cx) / this.width;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= this.height) continue;
      const row = ny * this.width;
      for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx;
        if (nx < 0 || nx >= this.width) continue;
        if (this.grid[row + nx] === ownerId) {
          return true;
        }
      }
    }
    return false;
  }

  getDirtyBounds(): DirtyBounds {
    return {
      dirty: this.dirty,
      minX: this.dirtyMinX,
      minY: this.dirtyMinY,
      maxX: this.dirtyMaxX,
      maxY: this.dirtyMaxY,
    };
  }

  clearDirty(): void {
    this.dirty = false;
    this.dirtyMinX = this.width;
    this.dirtyMinY = this.height;
    this.dirtyMaxX = -1;
    this.dirtyMaxY = -1;
  }

  private markDirty(cx: number, cy: number): void {
    if (!this.dirty) {
      this.dirty = true;
      this.dirtyMinX = cx;
      this.dirtyMaxX = cx;
      this.dirtyMinY = cy;
      this.dirtyMaxY = cy;
      return;
    }
    if (cx < this.dirtyMinX) this.dirtyMinX = cx;
    if (cx > this.dirtyMaxX) this.dirtyMaxX = cx;
    if (cy < this.dirtyMinY) this.dirtyMinY = cy;
    if (cy > this.dirtyMaxY) this.dirtyMaxY = cy;
  }

  private markDirtyByIndex(idx: number): void {
    const x = idx % this.width;
    const y = (idx - x) / this.width;
    this.markDirty(x, y);
  }

  recountAll(): void {
    const counts = this.entityCounts;
    counts.fill(0);
    const grid = this.grid;
    const total = this.totalCells;
    for (let i = 0; i < total; i++) {
      counts[grid[i]]++;
    }
  }

  /**
   * Stamps a circular starting base of radiusCells onto playable (non-WALL) cells.
   * Returns the number of cells stamped to entityId.
   */
  stampBase(
    entityId: number,
    centerX: number,
    centerY: number,
    radiusCells: number,
    options?: OverwriteGuardOptions,
  ): number {
    const rCeil = Math.ceil(radiusCells);
    const r2 = radiusCells * radiusCells + 0.25;
    const canOverwrite = options?.canOverwrite;
    const overwriteEpoch = options?.overwriteEpoch ?? 0;
    let stamped = 0;

    for (let dy = -rCeil; dy <= rCeil; dy++) {
      const ny = centerY + dy;
      if (ny < 0 || ny >= this.height) continue;
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        if (dx * dx + dy * dy > r2) continue;
        const nx = centerX + dx;
        if (nx < 0 || nx >= this.width) continue;
        const idx = ny * this.width + nx;
        const prev = this.grid[idx];
        if (prev === WALL_CELL) continue;
        if (prev !== entityId) {
          if (canOverwrite && !canOverwrite(idx, prev)) continue;
          this.entityCounts[prev]--;
          this.grid[idx] = entityId;
          this.entityCounts[entityId]++;
          this.markOverwritten(idx, overwriteEpoch);
          this.markDirty(nx, ny);
        }
        stamped++;
      }
    }

    return stamped;
  }

  /**
   * Safely clears an entity's active exposed trail: zeros ONLY cells owned by entityId
   * in trailGrid to prevent deleting overlapping invulnerable trails.
   */
  clearTrail(entityId: number, trailCells: number[]): void {
    const trailGrid = this.trailGrid;
    for (let i = 0; i < trailCells.length; i++) {
      const idx = trailCells[i];
      if (trailGrid[idx] === entityId) {
        trailGrid[idx] = 0;
      }
    }
    trailCells.length = 0;
  }

  /**
   * Writes entityId into trailGrid[idx] ONLY if currently empty (0).
   * Callers MUST inspect trailGrid[idx] for rival collisions BEFORE writing.
   */
  writeTrailCell(entityId: number, idx: number): void {
    if (this.trailGrid[idx] === 0) {
      this.trailGrid[idx] = entityId;
    }
  }

  /**
   * Clears all territory and exposed trail owned by an eliminated entity.
   */
  clearEntity(entityId: number, trailCells: number[]): void {
    this.clearTrail(entityId, trailCells);

    const grid = this.grid;
    const trailGrid = this.trailGrid;
    const total = this.totalCells;

    for (let i = 0; i < total; i++) {
      if (grid[i] === entityId) {
        grid[i] = NEUTRAL_CELL;
        this.markDirtyByIndex(i);
      }
      if (trailGrid[i] === entityId) {
        trailGrid[i] = 0;
      }
    }

    this.recountAll();
  }

  /**
   * Clears an entity's trail array plus a full trailGrid scan for any orphaned markers.
   */
  clearTrailByEntityScan(entityId: number, trailCells: number[]): void {
    this.clearTrail(entityId, trailCells);
    const trailGrid = this.trailGrid;
    const total = this.totalCells;
    for (let i = 0; i < total; i++) {
      if (trailGrid[i] === entityId) {
        trailGrid[i] = 0;
      }
    }
  }

  /**
   * Transfers all owned cells from fromId to toId, preserving exact counts and marking dirty + epoch.
   */
  transferTerritory(fromId: number, toId: number, overwriteEpoch = 0): number {
    if (fromId === toId) return 0;
    const grid = this.grid;
    const total = this.totalCells;
    let transferred = 0;

    for (let i = 0; i < total; i++) {
      if (grid[i] === fromId) {
        grid[i] = toId;
        this.markOverwritten(i, overwriteEpoch);
        this.markDirtyByIndex(i);
        transferred++;
      }
    }

    if (transferred > 0) {
      this.entityCounts[fromId] = 0;
      this.entityCounts[toId] += transferred;
    }

    return transferred;
  }

  /**
   * Zero-allocation Bresenham line trace from (x0, y0) to (x1, y1).
   * Writes unique ordered cell indices into internal buffer and returns a slice count.
   * Access via getBresenhamCell(i) for 0 <= i < count.
   */
  traceBresenham(x0: number, y0: number, x1: number, y1: number): number {
    let cx = x0;
    let cy = y0;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    let count = 0;
    const maxLen = this.bresenhamBuf.length;

    while (count < maxLen) {
      if (this.inBounds(cx, cy)) {
        this.bresenhamBuf[count++] = cy * this.width + cx;
      }
      if (cx === x1 && cy === y1) break;
      const e2 = err * 2;
      if (e2 > -dy) {
        err -= dy;
        cx += sx;
      }
      if (e2 < dx) {
        err += dx;
        cy += sy;
      }
    }

    return count;
  }

  getBresenhamCell(i: number): number {
    return this.bresenhamBuf[i];
  }

  /**
   * Zero-allocation Hybrid Flood Fill on territory re-entry:
   * 1. Converts trailCells to ownerId in grid & clears ownerId from trailGrid.
   * 2. Finds all 4-connected playable non-owner components, tracking size & touchesWall.
   * 3. Captures EVERY interior component (touchesWall === false, even > 50% of arena).
   *    If >= 2 touchesWall components exist (coast-to-coast bridge), keeps ONLY the single
   *    largest touchesWall component untouched and captures all smaller ones.
   * 4. Reports rivals whose active trailGrid cells were covered by the capture, and living
   *    entities whose ownedCells dropped to 0.
   */
  captureTerritory(
    ownerId: number,
    trailCells: number[],
    activeEntityIds: readonly number[],
    options?: OverwriteGuardOptions,
  ): CaptureResult {
    const grid = this.grid;
    const trailGrid = this.trailGrid;
    const w = this.width;
    const h = this.height;
    const total = this.totalCells;
    const canOverwrite = options?.canOverwrite;
    const overwriteEpoch = options?.overwriteEpoch ?? 0;

    const capturedRivalFlag = this.capturedRivalFlag;
    capturedRivalFlag.fill(0);

    let cellsGained = 0;

    // Step 1: Convert exposed trail cells into solid territory
    for (let i = 0; i < trailCells.length; i++) {
      const idx = trailCells[i];
      if (grid[idx] === WALL_CELL) continue;
      const tOwner = trailGrid[idx];
      if (tOwner === ownerId) {
        trailGrid[idx] = 0;
      }

      const prev = grid[idx];
      if (prev !== ownerId) {
        if (canOverwrite && !canOverwrite(idx, prev)) {
          continue;
        }
        if (tOwner !== 0 && tOwner !== ownerId) {
          capturedRivalFlag[tOwner] = 1;
        }
        this.entityCounts[prev]--;
        grid[idx] = ownerId;
        this.entityCounts[ownerId]++;
        this.markOverwritten(idx, overwriteEpoch);
        this.markDirtyByIndex(idx);
        cellsGained++;
      } else if (tOwner !== 0 && tOwner !== ownerId) {
        capturedRivalFlag[tOwner] = 1;
      }
    }
    trailCells.length = 0;

    // Step 2: 4-connected BFS over all playable non-owner cells
    const visited = this.visited;
    const queue = this.queue;
    const compId = this.compId;
    const compSize = this.compSize;
    const compTouchesWall = this.compTouchesWall;

    visited.fill(0);
    compId.fill(-1);

    let numComps = 0;
    let wallTouchingCount = 0;
    let largestWallComp = -1;
    let largestWallCompSize = -1;

    for (let start = 0; start < total; start++) {
      if (visited[start]) continue;
      const cellVal = grid[start];
      if (cellVal === WALL_CELL || cellVal === ownerId) continue;

      const cid = numComps++;
      let size = 0;
      let touchesWall = 0;

      let head = 0;
      let tail = 0;
      visited[start] = 1;
      compId[start] = cid;
      queue[tail++] = start;

      while (head < tail) {
        const idx = queue[head++];
        size++;

        const x = idx % w;
        const y = (idx - x) / w;

        // Left
        if (x === 0) {
          touchesWall = 1;
        } else {
          const n = idx - 1;
          const nv = grid[n];
          if (nv === WALL_CELL) {
            touchesWall = 1;
          } else if (nv !== ownerId && !visited[n]) {
            visited[n] = 1;
            compId[n] = cid;
            queue[tail++] = n;
          }
        }

        // Right
        if (x === w - 1) {
          touchesWall = 1;
        } else {
          const n = idx + 1;
          const nv = grid[n];
          if (nv === WALL_CELL) {
            touchesWall = 1;
          } else if (nv !== ownerId && !visited[n]) {
            visited[n] = 1;
            compId[n] = cid;
            queue[tail++] = n;
          }
        }

        // Up
        if (y === 0) {
          touchesWall = 1;
        } else {
          const n = idx - w;
          const nv = grid[n];
          if (nv === WALL_CELL) {
            touchesWall = 1;
          } else if (nv !== ownerId && !visited[n]) {
            visited[n] = 1;
            compId[n] = cid;
            queue[tail++] = n;
          }
        }

        // Down
        if (y === h - 1) {
          touchesWall = 1;
        } else {
          const n = idx + w;
          const nv = grid[n];
          if (nv === WALL_CELL) {
            touchesWall = 1;
          } else if (nv !== ownerId && !visited[n]) {
            visited[n] = 1;
            compId[n] = cid;
            queue[tail++] = n;
          }
        }
      }

      compSize[cid] = size;
      compTouchesWall[cid] = touchesWall;

      if (touchesWall === 1) {
        wallTouchingCount++;
        if (size > largestWallCompSize) {
          largestWallCompSize = size;
          largestWallComp = cid;
        }
      }
    }

    // Step 3: Decide which components to capture
    const capturedCompFlag = this.capturedCompFlag;
    let anyCaptured = false;
    for (let cid = 0; cid < numComps; cid++) {
      if (compTouchesWall[cid] === 0) {
        // Enclosed interior loop of ANY size (including > 50%)
        capturedCompFlag[cid] = 1;
        anyCaptured = true;
      } else if (wallTouchingCount >= 2 && cid !== largestWallComp) {
        // Smaller coastal pocket created by coast-to-coast bridge
        capturedCompFlag[cid] = 1;
        anyCaptured = true;
      } else {
        capturedCompFlag[cid] = 0;
      }
    }

    // Step 4: Fill captured components & detect covered rival trails
    if (anyCaptured) {
      for (let i = 0; i < total; i++) {
        const cid = compId[i];
        if (cid === -1 || capturedCompFlag[cid] === 0) continue;

        const prev = grid[i];
        if (prev !== ownerId && canOverwrite && !canOverwrite(i, prev)) {
          continue;
        }

        const tOwner = trailGrid[i];
        if (tOwner !== 0 && tOwner !== ownerId) {
          capturedRivalFlag[tOwner] = 1;
        }

        if (prev !== ownerId) {
          this.entityCounts[prev]--;
          grid[i] = ownerId;
          this.entityCounts[ownerId]++;
          this.markOverwritten(i, overwriteEpoch);
          this.markDirtyByIndex(i);
          cellsGained++;
        }
      }
    }

    // Step 5: Recount owned cells for all entities & check zero-territory eliminations
    this.recountAll();

    const capturedRivalTrailIds: number[] = [];
    const zeroTerritoryEntityIds: number[] = [];

    for (let i = 0; i < activeEntityIds.length; i++) {
      const eid = activeEntityIds[i];
      if (eid === ownerId) continue;
      if (capturedRivalFlag[eid] === 1) {
        capturedRivalTrailIds.push(eid);
      }
      if (this.entityCounts[eid] === 0) {
        zeroTerritoryEntityIds.push(eid);
      }
    }

    return {
      cellsGained,
      capturedRivalTrailIds,
      zeroTerritoryEntityIds,
    };
  }
}
