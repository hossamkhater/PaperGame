import { WALL_CELL, type ArenaMask, type ProjectedArenaPin } from '../map/arenaMask';
import type { GameEngine } from '../game/engine';
import type { Entity, GameEvent, GameMode, PlayerSlot } from '../game/types';
import {
  ARENA_COLORS,
  resolvePlayerColor,
  type PlayerColorTheme,
} from './palette';
import { resolveAvatarShape, traceAvatarShapePath } from './avatarShapes';
import {
  extractSmoothLoops,
  loopsToPath2D,
  type ContourPoint,
} from './smoothContours';

interface CameraState {
  x: number;
  y: number;
  initialized: boolean;
}

interface VisualTrailState {
  points: ContourPoint[];
  lastInsidePos: ContourPoint | null;
  lastX: number;
  lastY: number;
  hasLast: boolean;
}

interface ConfettiParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
  rotation: number;
  vRot: number;
}

interface FloatingPopup {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface JoystickVisualState {
  active: boolean;
  originX: number;
  originY: number;
  currentX: number;
  currentY: number;
  maxRadius: number;
}

const MAX_PARTICLES = 120;
const MAX_POPUPS = 16;
const TARGET_VISIBLE_CELLS_SHORT_SIDE = 36;
const SMOOTH_CONTOUR_PASSES = 2;
const VISUAL_TRAIL_MIN_STEP_PX = 3;

export class ArenaCanvasRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly arenaMask: ArenaMask;
  private readonly mode: GameMode;

  // Smooth organic arena silhouette computed once at match start
  private readonly arenaPath: Path2D;

  // Per-entity smooth Path2D cache (rebuilt ONLY on territoryGrid.dirty using tight bounds)
  private readonly entityPaths = new Map<number, Path2D>();
  private forcePathRebuild = true;

  // Per-entity tight bounding box scratch arrays (zero per-rebuild allocations)
  private readonly bboxMinX = new Int32Array(256);
  private readonly bboxMinY = new Int32Array(256);
  private readonly bboxMaxX = new Int32Array(256);
  private readonly bboxMaxY = new Int32Array(256);

  // Purely visual world-space continuous trail polylines (decoupled from grid collisions)
  private readonly visualTrails = new Map<number, VisualTrailState>();

  // Theme cache keyed by entityId (1..254)
  private readonly themeByEntityId: (PlayerColorTheme | null)[] = new Array(256).fill(null);

  // Per-player smooth cameras & last screen positions for exact 360° mouse steering
  private readonly cameras: [CameraState, CameraState] = [
    { x: 0, y: 0, initialized: false },
    { x: 0, y: 0, initialized: false },
  ];
  private readonly playerScreenPos: [{ x: number; y: number } | null, { x: number; y: number } | null] = [
    null,
    null,
  ];

  // Lightweight capped FX pools
  private readonly particles: ConfettiParticle[] = [];
  private readonly popups: FloatingPopup[] = [];

  private cssWidth = 1280;
  private cssHeight = 800;
  private dpr = 1;
  private fxTime = 0;
  private fxSeed = 918273;

  constructor(canvas: HTMLCanvasElement, arenaMask: ArenaMask, mode: GameMode) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Failed to acquire 2D rendering context');
    }
    this.ctx = ctx;
    this.arenaMask = arenaMask;
    this.mode = mode;

    const arenaLoops = extractSmoothLoops(
      arenaMask.cells,
      arenaMask.width,
      arenaMask.height,
      arenaMask.cellSize,
      (v) => v !== WALL_CELL,
      undefined,
      SMOOTH_CONTOUR_PASSES,
    );
    this.arenaPath = loopsToPath2D(arenaLoops);
  }

  private nextFxRand(): number {
    this.fxSeed = (this.fxSeed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.fxSeed ^ (this.fxSeed >>> 15), 1 | this.fxSeed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  resize(
    cssWidth: number,
    cssHeight: number,
    devicePixelRatio = window.devicePixelRatio || 1,
  ): void {
    const safeW = Math.max(1, Math.floor(cssWidth));
    const safeH = Math.max(1, Math.floor(cssHeight));
    const clampedDpr = Math.min(Math.max(devicePixelRatio, 1), 2);

    if (
      safeW === this.cssWidth &&
      safeH === this.cssHeight &&
      clampedDpr === this.dpr
    ) {
      return;
    }

    this.cssWidth = safeW;
    this.cssHeight = safeH;
    this.dpr = clampedDpr;

    this.canvas.width = Math.round(safeW * clampedDpr);
    this.canvas.height = Math.round(safeH * clampedDpr);
  }

  markFullRedraw(): void {
    this.forcePathRebuild = true;
  }

  getPlayerScreenPos(slot: PlayerSlot): { x: number; y: number } | null {
    return this.playerScreenPos[slot - 1];
  }

  ingestEvents(events: readonly GameEvent[], engine: GameEngine): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'CAPTURE') {
        const entity = engine.getEntityById(ev.entityId);
        const theme = resolvePlayerColor(entity?.colorId ?? 'blue');
        const label =
          ev.percentGained >= 0.1
            ? `+${ev.percentGained.toFixed(1)}%`
            : `+${ev.cellsGained}`;
        this.spawnPopup(ev.x, ev.y - 12, label, theme.fill);
        const burst = Math.min(18, Math.max(6, Math.floor(ev.cellsGained / 12)));
        this.spawnConfetti(ev.x, ev.y, burst, theme.fill);
      } else if (ev.type === 'PIN_CONQUERED') {
        const entity = engine.getEntityById(ev.entityId);
        const theme = resolvePlayerColor(entity?.colorId ?? 'blue');
        this.spawnPopup(ev.x, ev.y - 18, `★ ${ev.nameAr}`, theme.fill);
        this.spawnConfetti(ev.x, ev.y, 24, ARENA_COLORS.crownGold, theme.fill);
      } else if (ev.type === 'ELIMINATION') {
        const victim = engine.getEntityById(ev.victimId);
        const theme = resolvePlayerColor(victim?.colorId ?? 'red');
        this.spawnConfetti(ev.x, ev.y, 20, theme.fill, '#FFFFFF');
        this.resetVisualTrail(ev.victimId);
      } else if (ev.type === 'PLAYER_RESPAWN') {
        const entity = engine.getEntityById(ev.entityId);
        const theme = resolvePlayerColor(entity?.colorId ?? 'blue');
        this.spawnConfetti(ev.x, ev.y, 16, '#FFFFFF', theme.fill);
        this.resetVisualTrail(ev.entityId);
      }
    }
  }

  private resetVisualTrail(entityId: number): void {
    const state = this.visualTrails.get(entityId);
    if (state) {
      state.points.length = 0;
      state.lastInsidePos = null;
      state.hasLast = false;
    }
  }

  private spawnPopup(x: number, y: number, text: string, color: string): void {
    if (this.popups.length >= MAX_POPUPS) {
      this.popups.shift();
    }
    this.popups.push({
      x,
      y,
      text,
      color,
      life: 1.15,
      maxLife: 1.15,
    });
  }

  private spawnConfetti(
    x: number,
    y: number,
    count: number,
    primaryColor: string,
    secondaryColor?: string,
  ): void {
    const palette = secondaryColor
      ? [primaryColor, secondaryColor, '#FFD600', '#FFFFFF']
      : [primaryColor, '#FFD600', '#FFFFFF'];

    for (let i = 0; i < count; i++) {
      if (this.particles.length >= MAX_PARTICLES) {
        this.particles.shift();
      }
      const angle = this.nextFxRand() * Math.PI * 2;
      const speed = 35 + this.nextFxRand() * 115;
      const maxLife = 0.45 + this.nextFxRand() * 0.45;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 3.5 + this.nextFxRand() * 4,
        color: palette[Math.floor(this.nextFxRand() * palette.length)],
        life: maxLife,
        maxLife,
        rotation: this.nextFxRand() * Math.PI * 2,
        vRot: (this.nextFxRand() - 0.5) * 10,
      });
    }
  }

  private updateFx(dt: number): void {
    this.fxTime += dt;

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
      p.rotation += p.vRot * dt;
    }

    for (let i = this.popups.length - 1; i >= 0; i--) {
      const pop = this.popups[i];
      pop.life -= dt;
      if (pop.life <= 0) {
        this.popups.splice(i, 1);
        continue;
      }
      pop.y -= 28 * dt;
    }
  }

  private syncThemeCache(entities: readonly Entity[]): void {
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      this.themeByEntityId[e.id] = resolvePlayerColor(e.colorId);
    }
  }

  /**
   * Rebuilds smooth Paper.io 2 Path2D contours ONLY when territoryGrid.dirty is true,
   * scanning each entity's tight active bounding box for sub-millisecond capture updates.
   */
  private syncEntityPaths(engine: GameEngine): void {
    const territory = engine.territory;
    if (!this.forcePathRebuild && !territory.dirty) {
      return;
    }

    const w = territory.width;
    const h = territory.height;
    const grid = territory.grid;
    const cs = this.arenaMask.cellSize;

    const minX = this.bboxMinX;
    const minY = this.bboxMinY;
    const maxX = this.bboxMaxX;
    const maxY = this.bboxMaxY;

    minX.fill(w);
    minY.fill(h);
    maxX.fill(-1);
    maxY.fill(-1);

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const owner = grid[row + x];
        if (owner === 0 || owner === WALL_CELL) continue;
        if (x < minX[owner]) minX[owner] = x;
        if (x > maxX[owner]) maxX[owner] = x;
        if (y < minY[owner]) minY[owner] = y;
        if (y > maxY[owner]) maxY[owner] = y;
      }
    }

    const entities = engine.getEntities();
    this.entityPaths.clear();

    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e.alive || maxX[e.id] < minX[e.id]) continue;

      const loops = extractSmoothLoops(
        grid,
        w,
        h,
        cs,
        (v) => v === e.id,
        {
          minX: minX[e.id],
          minY: minY[e.id],
          maxX: maxX[e.id],
          maxY: maxY[e.id],
        },
        SMOOTH_CONTOUR_PASSES,
      );

      if (loops.length > 0) {
        this.entityPaths.set(e.id, loopsToPath2D(loops));
      }
    }

    this.forcePathRebuild = false;
    territory.clearDirty();
  }

  /**
   * Maintains buttery-smooth world-space trail polylines for visual rendering
   * with strict anti-teleport/respawn clearing.
   */
  private syncVisualTrails(entities: readonly Entity[]): void {
    const maxJump = this.arenaMask.cellSize * 2.5;
    const minStep2 = VISUAL_TRAIL_MIN_STEP_PX * VISUAL_TRAIL_MIN_STEP_PX;

    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      let state = this.visualTrails.get(e.id);
      if (!state) {
        state = {
          points: [],
          lastInsidePos: null,
          lastX: e.x,
          lastY: e.y,
          hasLast: false,
        };
        this.visualTrails.set(e.id, state);
      }

      if (!e.alive) {
        state.points.length = 0;
        state.lastInsidePos = null;
        state.hasLast = false;
        continue;
      }

      if (e.inTerritory || e.trailCells.length === 0) {
        state.points.length = 0;
        if (e.inTerritory) {
          state.lastInsidePos = { x: e.x, y: e.y };
        }
        state.lastX = e.x;
        state.lastY = e.y;
        state.hasLast = true;
        continue;
      }

      // Anti-teleport / respawn guard
      if (state.hasLast && Math.hypot(e.x - state.lastX, e.y - state.lastY) > maxJump) {
        state.points.length = 0;
        state.lastInsidePos = null;
      }

      if (state.points.length === 0) {
        if (state.lastInsidePos) {
          state.points.push({ x: state.lastInsidePos.x, y: state.lastInsidePos.y });
        }
        state.points.push({ x: e.x, y: e.y });
      } else {
        const lastPt = state.points[state.points.length - 1];
        const dx = e.x - lastPt.x;
        const dy = e.y - lastPt.y;
        if (dx * dx + dy * dy >= minStep2) {
          state.points.push({ x: e.x, y: e.y });
        }
      }

      state.lastX = e.x;
      state.lastY = e.y;
      state.hasLast = true;
    }
  }

  private updateCamera(cam: CameraState, target: Entity | undefined, dt: number): void {
    const fallback = this.arenaMask.worldSize * 0.5;
    const tx = target ? target.x : fallback;
    const ty = target ? target.y : fallback;

    if (!cam.initialized) {
      cam.x = tx;
      cam.y = ty;
      cam.initialized = true;
      return;
    }

    const dist = Math.hypot(tx - cam.x, ty - cam.y);
    if (dist > this.arenaMask.cellSize * 20) {
      cam.x = tx;
      cam.y = ty;
      return;
    }

    const t = 1 - Math.exp(-8.5 * Math.min(dt, 0.05));
    cam.x += (tx - cam.x) * t;
    cam.y += (ty - cam.y) * t;
  }

  private computeZoom(vp: ViewportRect): number {
    const shortSide = Math.min(vp.width, vp.height);
    return shortSide / (TARGET_VISIBLE_CELLS_SHORT_SIDE * this.arenaMask.cellSize);
  }

  private findLeaderEntityId(entities: readonly Entity[]): number {
    let bestId = -1;
    let bestOwned = 0;
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (e.alive && e.ownedCells > bestOwned) {
        bestOwned = e.ownedCells;
        bestId = e.id;
      }
    }
    return bestId;
  }

  private drawSmoothTrailRibbon(
    ctx: CanvasRenderingContext2D,
    entity: Entity,
    state: VisualTrailState,
    theme: PlayerColorTheme,
    cs: number,
  ): void {
    const pts = state.points;
    if (pts.length === 0) return;

    ctx.save();
    ctx.strokeStyle = theme.fill;
    ctx.globalAlpha = theme.id === 'yellow' ? 0.72 : 0.62;
    ctx.lineWidth = cs * 0.88;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();

    // Smooth midpoint quadratic spline terminating cleanly at live (entity.x, entity.y)
    ctx.moveTo(pts[0].x, pts[0].y);
    if (pts.length === 1) {
      ctx.lineTo(entity.x, entity.y);
    } else {
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1];
        const curr = pts[i];
        const mx = (prev.x + curr.x) * 0.5;
        const my = (prev.y + curr.y) * 0.5;
        ctx.quadraticCurveTo(prev.x, prev.y, mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.quadraticCurveTo(last.x, last.y, entity.x, entity.y);
    }

    ctx.stroke();
    ctx.restore();
  }

  private renderViewport(
    engine: GameEngine,
    vp: ViewportRect,
    cam: CameraState,
    trackedHuman: Entity | undefined,
    trackedSlot: PlayerSlot | null,
    leaderId: number,
  ): void {
    const ctx = this.ctx;
    const cs = this.arenaMask.cellSize;
    const zoom = this.computeZoom(vp);

    const vpCenterX = vp.x + vp.width * 0.5;
    const vpCenterY = vp.y + vp.height * 0.5;

    // Cache projected player screen position for exact 360° mouse steering
    if (trackedHuman && trackedSlot !== null) {
      this.playerScreenPos[trackedSlot - 1] = {
        x: vpCenterX + (trackedHuman.x - cam.x) * zoom,
        y: vpCenterY + (trackedHuman.y - cam.y) * zoom,
      };
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.x, vp.y, vp.width, vp.height);
    ctx.clip();

    // Cheerful sky-sea blue ocean backdrop
    ctx.fillStyle = ARENA_COLORS.seaWall;
    ctx.fillRect(vp.x, vp.y, vp.width, vp.height);

    // World space transform
    ctx.save();
    ctx.translate(vpCenterX, vpCenterY);
    ctx.scale(zoom, zoom);
    ctx.translate(-cam.x, -cam.y);

    const halfViewW = vp.width / (2 * zoom) + cs * 3;
    const halfViewH = vp.height / (2 * zoom) + cs * 3;
    const visMinCellX = Math.max(0, Math.floor((cam.x - halfViewW) / cs));
    const visMaxCellX = Math.min(this.arenaMask.width, Math.ceil((cam.x + halfViewW) / cs));
    const visMinCellY = Math.max(0, Math.floor((cam.y - halfViewH) / cs));
    const visMaxCellY = Math.min(this.arenaMask.height, Math.ceil((cam.y + halfViewH) / cs));

    // 1. Inside smooth organic arena silhouette: pure solid white (#FFFFFF), 3D territories, & smooth trails
    ctx.save();
    ctx.clip(this.arenaPath, 'evenodd');

    // Pure, solid, crisp white neutral paper surface (#FFFFFF) — ZERO grid lines, patterns, or dots
    ctx.fillStyle = ARENA_COLORS.neutralLand;
    ctx.fillRect(
      visMinCellX * cs,
      visMinCellY * cs,
      (visMaxCellX - visMinCellX) * cs,
      (visMaxCellY - visMinCellY) * cs,
    );

    // Smooth 3D extruded entity territories (Pass A: all depth skirts, Pass B: all vivid top surfaces)
    const entities = engine.getEntities();
    const skirtOffsetY = cs * 0.42;

    // Pass A: 3D Depth skirts
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e.alive) continue;
      const path = this.entityPaths.get(e.id);
      if (!path) continue;
      const theme = this.themeByEntityId[e.id] ?? resolvePlayerColor(e.colorId);

      ctx.save();
      ctx.translate(0, skirtOffsetY);
      ctx.fillStyle = theme.depth;
      ctx.fill(path, 'evenodd');
      ctx.restore();
    }

    // Pass B: Vivid top surfaces + seam-sealing stroke (crisp 2px #D4A800 rim for yellow on white)
    const seamStrokeW = Math.max(1.2, 1.5 / zoom);
    const yellowRimW = Math.max(1.6, 2.0 / zoom);
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e.alive) continue;
      const path = this.entityPaths.get(e.id);
      if (!path) continue;
      const theme = this.themeByEntityId[e.id] ?? resolvePlayerColor(e.colorId);

      ctx.fillStyle = theme.fill;
      ctx.fill(path, 'evenodd');

      ctx.strokeStyle = theme.id === 'yellow' ? '#D4A800' : theme.fill;
      ctx.lineWidth = theme.id === 'yellow' ? yellowRimW : seamStrokeW;
      ctx.lineJoin = 'round';
      ctx.stroke(path);
    }

    // Smooth continuous 360° trail ribbons inside arena silhouette clip
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e.alive || e.trailCells.length === 0) continue;
      const trailState = this.visualTrails.get(e.id);
      if (!trailState || trailState.points.length === 0) continue;
      const theme = this.themeByEntityId[e.id] ?? resolvePlayerColor(e.colorId);
      this.drawSmoothTrailRibbon(ctx, e, trailState, theme, cs);
    }

    ctx.restore(); // End arena silhouette clip

    // 2. Bold silky-smooth coastline outline (#1E3A5F) ON TOP of territories & trails
    ctx.save();
    ctx.strokeStyle = ARENA_COLORS.coastlineOutline;
    ctx.lineWidth = Math.max(2.6, 3.5 / zoom);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke(this.arenaPath);
    ctx.restore();

    // 3. Pin markers in world space (exact arenaMask.pins coordinates, never shifted)
    const humans = entities.filter((e) => e.isHuman);
    for (let i = 0; i < this.arenaMask.pins.length; i++) {
      const pin = this.arenaMask.pins[i];
      if (
        pin.worldX < cam.x - halfViewW ||
        pin.worldX > cam.x + halfViewW ||
        pin.worldY < cam.y - halfViewH ||
        pin.worldY > cam.y + halfViewH
      ) {
        continue;
      }
      this.drawPinMarker(ctx, pin, humans, trackedHuman, zoom);
    }

    // 5. Rotating 3D Paper.io 2 avatars + upright golden crown on #1 leader
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e.alive) continue;
      this.drawEntityAvatar(ctx, e, e.id === leaderId, cs);
    }

    // 6. Confetti particles in world space
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const alpha = Math.max(0, p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size * 0.5, -p.size * 0.35, p.size, p.size * 0.7);
      ctx.restore();
    }

    // 7. Floating popups (+X%, pin badges)
    for (let i = 0; i < this.popups.length; i++) {
      const pop = this.popups[i];
      const alpha = Math.min(1, (pop.life / pop.maxLife) * 1.6);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `900 ${Math.max(12, Math.round(14 / zoom))}px Cairo, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(3, 4 / zoom);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#FFFFFF';
      ctx.strokeText(pop.text, pop.x, pop.y);
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, pop.x, pop.y);
      ctx.restore();
    }

    ctx.restore(); // End world-space transform

    // 8. Viewport-strict clamped Arabic pin labels with zero-overlap collision hiding
    this.drawDeClutteredPinLabels(ctx, vp, cam, zoom);

    ctx.restore(); // End viewport clip
  }

  private drawPinMarker(
    ctx: CanvasRenderingContext2D,
    pin: ProjectedArenaPin,
    humans: readonly Entity[],
    trackedHuman: Entity | undefined,
    zoom: number,
  ): void {
    const r = Math.max(6.2, (pin.isCapital ? 9 : 7.2) / Math.sqrt(zoom));

    let conqueror: Entity | undefined;
    if (trackedHuman && trackedHuman.conqueredPinIds.includes(pin.id)) {
      conqueror = trackedHuman;
    } else {
      conqueror = humans.find((h) => h.conqueredPinIds.includes(pin.id));
    }

    ctx.save();
    ctx.translate(pin.worldX, pin.worldY);

    ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.beginPath();
    ctx.arc(0, r * 0.25, r, 0, Math.PI * 2);
    ctx.fill();

    if (conqueror) {
      const theme = resolvePlayerColor(conqueror.colorId);
      ctx.fillStyle = theme.fill;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = Math.max(2, r * 0.28);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = Math.max(1.8, r * 0.26);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-r * 0.38, 0.05 * r);
      ctx.lineTo(-r * 0.08, r * 0.36);
      ctx.lineTo(r * 0.42, -r * 0.3);
      ctx.stroke();
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = ARENA_COLORS.pinGoldRim;
      ctx.lineWidth = Math.max(2.2, r * 0.32);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = pin.isCapital
        ? ARENA_COLORS.pinGoldRim
        : ARENA_COLORS.coastlineOutline;
      ctx.beginPath();
      ctx.arc(0, 0, r * (pin.isCapital ? 0.42 : 0.3), 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawDeClutteredPinLabels(
    ctx: CanvasRenderingContext2D,
    vp: ViewportRect,
    cam: CameraState,
    zoom: number,
  ): void {
    const vpCenterX = vp.x + vp.width * 0.5;
    const vpCenterY = vp.y + vp.height * 0.5;
    const vpLeft = vp.x + 8;
    const vpRight = vp.x + vp.width - 8;

    // Only consider pins whose projected screen center lies strictly inside this viewport's visible frame
    const visible: {
      pin: ProjectedArenaPin;
      sx: number;
      sy: number;
      dist2: number;
    }[] = [];

    for (let i = 0; i < this.arenaMask.pins.length; i++) {
      const pin = this.arenaMask.pins[i];
      const sx = vpCenterX + (pin.worldX - cam.x) * zoom;
      const sy = vpCenterY + (pin.worldY - cam.y) * zoom;
      if (
        sx < vpLeft ||
        sx > vpRight ||
        sy < vp.y + 44 ||
        sy > vp.y + vp.height - 16
      ) {
        continue;
      }
      const dx = sx - vpCenterX;
      const dy = sy - vpCenterY;
      visible.push({ pin, sx, sy, dist2: dx * dx + dy * dy });
    }

    visible.sort((a, b) => {
      if (a.pin.isCapital !== b.pin.isCapital) {
        return a.pin.isCapital ? -1 : 1;
      }
      return a.dist2 - b.dist2;
    });

    const placedBoxes: LabelBox[] = [];
    const fontSize = vp.width < 460 ? 12 : 13;
    ctx.save();
    ctx.font = `700 ${fontSize}px Cairo, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4;

    const padX = 7;
    const padY = 4;
    const labelOffsetY = 12;

    for (let i = 0; i < visible.length; i++) {
      const item = visible[i];
      const text = item.pin.nameAr;
      const metrics = ctx.measureText(text);
      const textW = Math.max(24, metrics.width);
      const boxW = textW + padX * 2;
      const boxH = fontSize + padY * 2;

      // Clamp label horizontally strictly inside [vpLeft, vpRight] BEFORE collision-checking
      const minCenterX = vpLeft + boxW * 0.5;
      const maxCenterX = vpRight - boxW * 0.5;
      if (minCenterX > maxCenterX) continue;

      const clampedX = Math.max(minCenterX, Math.min(maxCenterX, item.sx));
      const bx = clampedX - boxW * 0.5;
      const by = item.sy - labelOffsetY - boxH;

      let overlaps = false;
      for (let b = 0; b < placedBoxes.length; b++) {
        const prev = placedBoxes[b];
        if (
          bx < prev.x + prev.w &&
          bx + boxW > prev.x &&
          by < prev.y + prev.h &&
          by + boxH > prev.y
        ) {
          overlaps = true;
          break;
        }
      }

      if (overlaps) continue;

      placedBoxes.push({ x: bx, y: by, w: boxW, h: boxH });

      const drawY = item.sy - labelOffsetY;
      ctx.strokeStyle = ARENA_COLORS.pinLabelHalo;
      ctx.strokeText(text, clampedX, drawY);
      ctx.fillStyle = ARENA_COLORS.pinLabelText;
      ctx.fillText(text, clampedX, drawY);
    }

    ctx.restore();
  }

  private drawEntityAvatar(
    ctx: CanvasRenderingContext2D,
    entity: Entity,
    isLeader: boolean,
    cs: number,
  ): void {
    const theme = this.themeByEntityId[entity.id] ?? resolvePlayerColor(entity.colorId);
    const shapeId = resolveAvatarShape(entity.shapeId);
    const size = cs * 1.2;
    const half = size * 0.5;
    const depthOffset = cs * 0.36;

    ctx.save();

    if (entity.invulnerableTimer > 0) {
      const pulse = 0.45 + 0.5 * Math.abs(Math.sin(this.fxTime * 14));
      ctx.globalAlpha = pulse;

      ctx.save();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(entity.x, entity.y, size * 0.88, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 1. 3D Depth Skirt: offset downward in world Y, rotated to entity.angle
    ctx.save();
    ctx.translate(entity.x, entity.y + depthOffset);
    ctx.rotate(entity.angle);
    ctx.fillStyle = theme.depth;
    traceAvatarShapePath(ctx, shapeId, size);
    ctx.fill();
    ctx.restore();

    // 2. Vivid Shaped Top Face rotated to entity.angle + directional eyes along local +x
    ctx.save();
    ctx.translate(entity.x, entity.y);
    ctx.rotate(entity.angle);

    ctx.fillStyle = theme.fill;
    traceAvatarShapePath(ctx, shapeId, size);
    ctx.fill();

    ctx.strokeStyle = theme.avatarBorder ?? 'rgba(15, 23, 42, 0.16)';
    ctx.lineWidth = theme.avatarBorder ? 1.9 : 1.2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Expressive eyes looking forward along local +x (tuned slightly per shape silhouette)
    const eyeForward = shapeId === 'pill' ? size * 0.22 : shapeId === 'diamond' ? size * 0.14 : size * 0.16;
    const eyeSpread = shapeId === 'pill' ? size * 0.18 : size * 0.21;
    const eyeR = size * 0.155;
    const pupilR = eyeR * 0.52;
    const pupilShift = eyeR * 0.35;

    for (const side of [-1, 1] as const) {
      const ex = eyeForward;
      const ey = eyeSpread * side;

      ctx.fillStyle = theme.eyeColor;
      ctx.beginPath();
      ctx.arc(ex, ey, eyeR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = theme.pupilColor;
      ctx.beginPath();
      ctx.arc(ex + pupilShift, ey, pupilR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 3. Golden Crown drawn UPRIGHT in unrotated world space above #1 leader
    if (isLeader) {
      const cw = size * 0.74;
      const ch = size * 0.46;
      const crownCenterY = entity.y - half * 1.6;
      ctx.save();
      ctx.translate(entity.x, crownCenterY);
      ctx.fillStyle = ARENA_COLORS.crownGold;
      ctx.strokeStyle = ARENA_COLORS.crownStroke;
      ctx.lineWidth = 1.4;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-cw * 0.5, ch * 0.45);
      ctx.lineTo(-cw * 0.5, -ch * 0.25);
      ctx.lineTo(-cw * 0.18, ch * 0.08);
      ctx.lineTo(0, -ch * 0.48);
      ctx.lineTo(cw * 0.18, ch * 0.08);
      ctx.lineTo(cw * 0.5, -ch * 0.25);
      ctx.lineTo(cw * 0.5, ch * 0.45);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  private drawMinimap(engine: GameEngine): void {
    const ctx = this.ctx;
    const isSmallScreen = this.cssWidth < 520;
    const mapSize = isSmallScreen ? 96 : 124;
    const pad = 12;

    const x =
      this.mode === '2p'
        ? Math.round((this.cssWidth - mapSize) * 0.5)
        : pad;
    const y = this.cssHeight - mapSize - pad;

    ctx.save();

    // Card frame
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.strokeStyle = '#1E3A5F';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x - 4, y - 4, mapSize + 8, mapSize + 8, 12);
    ctx.fill();
    ctx.stroke();

    // Inner smooth vector minimap using the exact same cached Path2Ds
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, mapSize, mapSize, 8);
    ctx.clip();

    ctx.fillStyle = ARENA_COLORS.seaWall;
    ctx.fillRect(x, y, mapSize, mapSize);

    const worldScale = mapSize / this.arenaMask.worldSize;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(worldScale, worldScale);

    // Smooth white arena silhouette
    ctx.fillStyle = ARENA_COLORS.neutralLand;
    ctx.fill(this.arenaPath, 'evenodd');

    // Smooth live entity territories clipped inside silhouette
    ctx.save();
    ctx.clip(this.arenaPath, 'evenodd');
    const entities = engine.getEntities();
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e.alive) continue;
      const path = this.entityPaths.get(e.id);
      if (!path) continue;
      const theme = this.themeByEntityId[e.id] ?? resolvePlayerColor(e.colorId);
      ctx.fillStyle = theme.fill;
      ctx.fill(path, 'evenodd');
    }
    ctx.restore();

    // Crisp miniature coastline outline
    ctx.strokeStyle = ARENA_COLORS.coastlineOutline;
    ctx.lineWidth = 1.2 / worldScale;
    ctx.lineJoin = 'round';
    ctx.stroke(this.arenaPath);

    ctx.restore();
    ctx.restore();

    const scaleX = mapSize / this.arenaMask.width;
    const scaleY = mapSize / this.arenaMask.height;
    const humans = entities.filter((e) => e.isHuman);

    // Remaining unconquered pins as gold dots
    for (let i = 0; i < this.arenaMask.pins.length; i++) {
      const pin = this.arenaMask.pins[i];
      const conquered = humans.some((h) => h.conqueredPinIds.includes(pin.id));
      if (conquered) continue;
      ctx.fillStyle = ARENA_COLORS.pinGoldRim;
      ctx.beginPath();
      ctx.arc(x + pin.gridX * scaleX, y + pin.gridY * scaleY, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Blinking human dot(s)
    const blinkScale = 0.85 + 0.35 * Math.abs(Math.sin(this.fxTime * 7));
    for (let i = 0; i < humans.length; i++) {
      const h = humans[i];
      if (!h.alive) continue;
      const theme = resolvePlayerColor(h.colorId);
      const hx = x + (h.x / this.arenaMask.cellSize) * scaleX;
      const hy = y + (h.y / this.arenaMask.cellSize) * scaleY;

      ctx.fillStyle = theme.fill;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(hx, hy, 4.2 * blinkScale, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawJoystickOverlay(joystick: JoystickVisualState): void {
    if (!joystick.active) return;
    const ctx = this.ctx;

    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.strokeStyle = 'rgba(30, 58, 95, 0.55)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(joystick.originX, joystick.originY, joystick.maxRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(joystick.currentX, joystick.currentY, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  render(
    engine: GameEngine,
    dt: number,
    joystick?: JoystickVisualState,
  ): void {
    const entities = engine.getEntities();
    this.syncThemeCache(entities);
    this.syncEntityPaths(engine);
    this.syncVisualTrails(entities);
    this.updateFx(dt);

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    const leaderId = this.findLeaderEntityId(entities);

    if (this.mode === '2p') {
      const halfW = Math.floor(this.cssWidth * 0.5);
      const dividerW = 4;
      const leftW = halfW - dividerW * 0.5;
      const rightX = halfW + dividerW * 0.5;
      const rightW = this.cssWidth - rightX;

      const p1 = engine.getHuman(1);
      const p2 = engine.getHuman(2);

      this.updateCamera(this.cameras[0], p1, dt);
      this.updateCamera(this.cameras[1], p2, dt);

      // Physical LEFT viewport = Player 1 (WASD)
      this.renderViewport(
        engine,
        { x: 0, y: 0, width: leftW, height: this.cssHeight },
        this.cameras[0],
        p1,
        1,
        leaderId,
      );

      // Physical RIGHT viewport = Player 2 (Arrows)
      this.renderViewport(
        engine,
        { x: rightX, y: 0, width: rightW, height: this.cssHeight },
        this.cameras[1],
        p2,
        2,
        leaderId,
      );

      ctx.fillStyle = ARENA_COLORS.splitDivider;
      ctx.fillRect(leftW, 0, dividerW, this.cssHeight);
    } else {
      const p1 = engine.getHuman(1);
      this.updateCamera(this.cameras[0], p1, dt);
      this.renderViewport(
        engine,
        { x: 0, y: 0, width: this.cssWidth, height: this.cssHeight },
        this.cameras[0],
        p1,
        1,
        leaderId,
      );
    }

    this.drawMinimap(engine);

    if (this.mode === '1p' && joystick && joystick.active) {
      this.drawJoystickOverlay(joystick);
    }

    ctx.restore();
  }

  dispose(): void {
    this.particles.length = 0;
    this.popups.length = 0;
    this.entityPaths.clear();
    this.visualTrails.clear();
  }
}
