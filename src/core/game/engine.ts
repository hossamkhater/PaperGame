import { WALL_CELL, type ArenaMask } from '../map/arenaMask';
import {
  pickBotAvatarShape,
  resolveAvatarShape,
  type AvatarShapeId,
} from '../render/avatarShapes';
import {
  angleDiff,
  createInitialBotState,
  normalizeAngle,
  updateBotAI,
  type RngFn,
} from './botAI';
import {
  BASE_SPEED_CELLS_PER_SEC,
  BOT_ARABIC_NAMES,
  BOT_HUMAN_TERRITORY_BUFFER_CELLS,
  BOT_RESPAWN_DELAY_SEC,
  BOT_RESPAWN_PAUSE_PERCENT,
  BOT_RESPAWN_RETRY_DELAY_SEC,
  BOT_TUNING,
  DEFAULT_COLOR_PALETTE,
  DEFAULT_FULL_EGYPT_VICTORY_PERCENT,
  DEFAULT_GOVERNORATE_VICTORY_PERCENT,
  FIXED_DT,
  HEAD_RADIUS_CELLS,
  HUMAN_TURN_RATE_DEG,
  MAX_FRAME_DT,
  MIN_OWNED_CELLS_FOR_IN_TERRITORY_RESPAWN,
  RESPAWN_INVULN_SEC,
  ROUND_OVER_DELAY_SEC,
  STARTING_BASE_RADIUS_CELLS,
} from './constants';
import { TerritoryGrid } from './territoryGrid';
import type {
  EliminationReason,
  EngineSnapshot,
  EngineTestFixtures,
  Entity,
  GameConfig,
  GameEvent,
  HumanInput,
  MatchPhase,
  PlayerRoundScore,
  PlayerSlot,
} from './types';

export function mulberry32(seed: number): RngFn {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function computeAdaptiveBotCount(
  totalPlayableCells: number,
  mode: '1p' | '2p',
  arenaMode?: 'governorate' | 'full_egypt',
): number {
  if (arenaMode === 'full_egypt') {
    return mode === '1p' ? 9 : 8;
  }
  if (totalPlayableCells < 5000) {
    return mode === '1p' ? 5 : 4;
  }
  if (totalPlayableCells <= 9000) {
    return mode === '1p' ? 6 : 5;
  }
  if (totalPlayableCells <= 13000) {
    return mode === '1p' ? 7 : 6;
  }
  return mode === '1p' ? 8 : 7;
}

export interface GameEngine {
  readonly arenaMask: ArenaMask;
  readonly territory: TerritoryGrid;
  setHumanInput(slot: PlayerSlot, input: HumanInput): void;
  step(dtSeconds: number): GameEvent[];
  pause(): void;
  resume(): void;
  getPhase(): MatchPhase;
  getTick(): number;
  getElapsedSec(): number;
  getEntities(): readonly Entity[];
  getEntityById(id: number): Entity | undefined;
  getHuman(slot: PlayerSlot): Entity | undefined;
  getSnapshot(): EngineSnapshot;
}

export function createEngine(
  config: GameConfig,
  fixtures?: EngineTestFixtures,
): GameEngine {
  const { arenaMask, mode, difficulty } = config;
  const rng = mulberry32(config.seed ?? 1337);
  const cellSize = arenaMask.cellSize;
  const worldSize = arenaMask.worldSize;
  const width = arenaMask.width;
  const height = arenaMask.height;
  const speedPxPerSec = BASE_SPEED_CELLS_PER_SEC * cellSize;
  const headRadiusPx = HEAD_RADIUS_CELLS * cellSize;
  const headCollisionDistPx = headRadiusPx * 2;
  const humanTurnRateRad = (HUMAN_TURN_RATE_DEG * Math.PI) / 180;
  const botTurnRateRad = (BOT_TUNING[difficulty].turnRateDeg * Math.PI) / 180;
  const autopilotTurnRateRad = (BOT_TUNING.medium.turnRateDeg * Math.PI) / 180;

  const victoryPercent =
    arenaMask.metadata.mode === 'full_egypt'
      ? (config.victoryThresholds?.fullEgyptPercent ?? DEFAULT_FULL_EGYPT_VICTORY_PERCENT)
      : (config.victoryThresholds?.governoratePercent ?? DEFAULT_GOVERNORATE_VICTORY_PERCENT);

  const territory = new TerritoryGrid(arenaMask);

  const entities: Entity[] = [];
  const entityById = new Map<number, Entity>();
  const manualInputs = new Map<PlayerSlot, HumanInput>();

  // Pre-death score snapshots so simultaneous 2P deaths have exact tie-break metrics
  const preDeathPercent = new Map<number, number>();
  const preDeathOwned = new Map<number, number>();

  // Pick safe initial angle pointing toward interior away from nearest wall
  function computeSafeInitialAngle(gx: number, gy: number): number {
    let bestAngle = 0;
    let bestScore = -Infinity;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      let score = 0;
      for (const d of [2, 4, 6]) {
        const nx = Math.round(gx + Math.cos(a) * d);
        const ny = Math.round(gy + Math.sin(a) * d);
        if (!territory.inBounds(nx, ny)) {
          score -= 100;
          break;
        }
        const wd = territory.wallDist[ny * width + nx];
        if (wd === 0) {
          score -= 100;
          break;
        }
        score += wd;
      }
      if (score > bestScore) {
        bestScore = score;
        bestAngle = a;
      }
    }
    return normalizeAngle(bestAngle);
  }

  // Validate and build human setups
  const expectedHumans = mode === '2p' ? 2 : 1;
  const humanSetups = config.humans.slice(0, expectedHumans);
  if (humanSetups.length < expectedHumans) {
    throw new Error(`Expected at least ${expectedHumans} human setup(s) for mode '${mode}'`);
  }

  const usedColors = new Set<string>(humanSetups.map((h) => h.colorId));
  const availableBotColors = DEFAULT_COLOR_PALETTE.filter((c) => !usedColors.has(c));

  const initialHumanLives = mode === '1p' && difficulty === 'easy' ? 3 : 1;

  // Spacious 1P interior spawn: highest wallDist cell >= 5 cells clear of all pins
  // (ties broken deterministically toward arena center). Leaves 2P & Phase 1 humanSpawns untouched.
  function findSpacious1PInteriorSpawn(): { x: number; y: number } | null {
    const centerX = width * 0.5;
    const centerY = height * 0.5;
    const minPinDist2 = 25; // >= 5 cells clear of all pins (0 frame-0 pin captures)

    let bestX = -1;
    let bestY = -1;
    let bestWd = -1;
    let bestCenterD2 = Infinity;

    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const idx = row + x;
        if (territory.grid[idx] === WALL_CELL) continue;
        const wd = territory.wallDist[idx];
        if (wd < bestWd) continue;

        let clearOfPins = true;
        for (let p = 0; p < arenaMask.pins.length; p++) {
          const pin = arenaMask.pins[p];
          const dx = x - pin.gridX;
          const dy = y - pin.gridY;
          if (dx * dx + dy * dy < minPinDist2) {
            clearOfPins = false;
            break;
          }
        }
        if (!clearOfPins) continue;

        const cD2 = (x - centerX) ** 2 + (y - centerY) ** 2;
        if (wd > bestWd || (wd === bestWd && cD2 < bestCenterD2)) {
          bestWd = wd;
          bestCenterD2 = cD2;
          bestX = x;
          bestY = y;
        }
      }
    }

    return bestX !== -1 ? { x: bestX, y: bestY } : null;
  }

  const humanIds = new Set<number>();
  const humanShapes: AvatarShapeId[] = [];

  // Create human entities (IDs 1..expectedHumans)
  for (let i = 0; i < expectedHumans; i++) {
    const setup = humanSetups[i];
    const id = i + 1;
    humanIds.add(id);
    const override = fixtures?.spawnOverrides?.[id];
    const defaultSpawn =
      mode === '1p' && !override
        ? (findSpacious1PInteriorSpawn() ?? arenaMask.humanSpawns[0])
        : (arenaMask.humanSpawns[i] ?? arenaMask.humanSpawns[0]);
    const gx = override ? override.gridX : defaultSpawn.x;
    const gy = override ? override.gridY : defaultSpawn.y;
    const angle =
      override?.angle !== undefined
        ? normalizeAngle(override.angle)
        : computeSafeInitialAngle(gx, gy);
    const shapeId = resolveAvatarShape(
      setup.shapeId ?? (setup.slot === 2 ? 'circle' : 'rounded_square'),
    );
    humanShapes.push(shapeId);

    territory.stampBase(id, gx, gy, STARTING_BASE_RADIUS_CELLS);

    const entity: Entity = {
      id,
      isHuman: true,
      playerSlot: setup.slot,
      name: setup.name,
      colorId: setup.colorId,
      shapeId,
      x: (gx + 0.5) * cellSize,
      y: (gy + 0.5) * cellSize,
      angle,
      targetAngle: angle,
      speed: speedPxPerSec,
      alive: true,
      inTerritory: true,
      trailCells: [],
      ownedCells: 0,
      percent: 0,
      eliminations: 0,
      conqueredPinIds: [],
      livesRemaining: initialHumanLives,
      invulnerableTimer: 0,
      botState: config.humanAutopilot
        ? createInitialBotState(rng, 'medium', gx, gy, angle)
        : null,
    };

    entities.push(entity);
    entityById.set(id, entity);
  }

  /**
   * Strictly verifies that a candidate spawn cell (cx, cy) and its surrounding safety buffer
   * (covering the starting base radius + clear margin) contain ZERO human-owned cells,
   * ZERO cells adjacent to human territory, and ZERO active trail cells.
   */
  function isSpawnClearOfTerritoryAndTrails(
    cx: number,
    cy: number,
    forbiddenOwners: ReadonlySet<number>,
    bufferCells: number,
  ): boolean {
    if (!territory.inBounds(cx, cy)) return false;
    const centerIdx = cy * width + cx;
    if (territory.grid[centerIdx] === WALL_CELL || territory.trailGrid[centerIdx] !== 0) {
      return false;
    }

    const rCeil = Math.ceil(bufferCells);
    const r2 = bufferCells * bufferCells;

    for (let dy = -rCeil; dy <= rCeil; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= height) continue;
      const row = ny * width;
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        if (dx * dx + dy * dy > r2) continue;
        const nx = cx + dx;
        if (nx < 0 || nx >= width) continue;
        const idx = row + nx;
        if (territory.trailGrid[idx] !== 0) {
          return false;
        }
        const owner = territory.grid[idx];
        if (owner !== 0 && owner !== WALL_CELL && forbiddenOwners.has(owner)) {
          return false;
        }
      }
    }

    return true;
  }

  function isBotSpawnSafeFromHumans(cx: number, cy: number): boolean {
    return isSpawnClearOfTerritoryAndTrails(
      cx,
      cy,
      humanIds,
      BOT_HUMAN_TERRITORY_BUFFER_CELLS,
    );
  }

  // Helper to find a safe spawn cell with minWallDist and max separation from reference entities
  function findSafeSpawnCell(
    minWallDist: number,
    minHumanDist: number,
    avoidUnconqueredPins: boolean,
    excludeEntityId?: number,
    options?: {
      forBot?: boolean;
      minOtherEntityDist?: number;
      avoidOtherHumansTerritory?: boolean;
    },
  ): { x: number; y: number } | null {
    const forBot = options?.forBot === true;
    const minOtherEntityDist = options?.minOtherEntityDist ?? (forBot ? 6 : 5);
    const minOtherD2Required = minOtherEntityDist * minOtherEntityDist;
    const avoidOtherHumansTerritory = options?.avoidOtherHumansTerritory === true;

    const otherHumanIds = new Set<number>();
    if (avoidOtherHumansTerritory) {
      for (const hid of humanIds) {
        if (hid !== excludeEntityId) otherHumanIds.add(hid);
      }
    }

    const humans = entities.filter(
      (e) => e.isHuman && e.alive && e.id !== excludeEntityId,
    );
    const activeEntities = entities.filter(
      (e) => e.alive && e.id !== excludeEntityId,
    );
    const minHumanDist2 = minHumanDist * minHumanDist;

    let bestX = -1;
    let bestY = -1;
    let bestScore = -Infinity;

    // First check precomputed arenaMask.botSpawns when suitable
    if (!avoidUnconqueredPins && minHumanDist >= 8) {
      for (const sp of arenaMask.botSpawns) {
        const idx = sp.y * width + sp.x;
        if (territory.grid[idx] === WALL_CELL || territory.wallDist[idx] < minWallDist) {
          continue;
        }
        if (forBot && !isBotSpawnSafeFromHumans(sp.x, sp.y)) {
          continue;
        }
        if (
          avoidOtherHumansTerritory &&
          otherHumanIds.size > 0 &&
          !isSpawnClearOfTerritoryAndTrails(
            sp.x,
            sp.y,
            otherHumanIds,
            STARTING_BASE_RADIUS_CELLS + 1,
          )
        ) {
          continue;
        }

        let ok = true;
        let minActiveD2 = Infinity;
        for (const h of humans) {
          const d2 = (sp.x - h.x / cellSize) ** 2 + (sp.y - h.y / cellSize) ** 2;
          if (d2 < minHumanDist2) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;

        for (const other of activeEntities) {
          const d2 = (sp.x - other.x / cellSize) ** 2 + (sp.y - other.y / cellSize) ** 2;
          if (d2 < minActiveD2) minActiveD2 = d2;
        }
        if (minActiveD2 < minOtherD2Required) continue;

        const neutralBonus = territory.grid[idx] === 0 ? 5 : 0;
        const score = Math.sqrt(minActiveD2) + territory.wallDist[idx] * 0.25 + neutralBonus;
        if (score > bestScore) {
          bestScore = score;
          bestX = sp.x;
          bestY = sp.y;
        }
      }
      if (bestX !== -1) return { x: bestX, y: bestY };
    }

    const scanWithStride = (stride: number): { x: number; y: number } | null => {
      let scanBestX = -1;
      let scanBestY = -1;
      let scanBestScore = -Infinity;

      for (let y = 2; y < height - 2; y += stride) {
        const row = y * width;
        for (let x = 2; x < width - 2; x += stride) {
          const idx = row + x;
          if (territory.grid[idx] === WALL_CELL || territory.wallDist[idx] < minWallDist) {
            continue;
          }
          if (territory.trailGrid[idx] !== 0) continue;

          if (forBot && !isBotSpawnSafeFromHumans(x, y)) {
            continue;
          }
          if (
            avoidOtherHumansTerritory &&
            otherHumanIds.size > 0 &&
            !isSpawnClearOfTerritoryAndTrails(
              x,
              y,
              otherHumanIds,
              STARTING_BASE_RADIUS_CELLS + 1,
            )
          ) {
            continue;
          }

          let ok = true;
          for (const h of humans) {
            const d2 = (x - h.x / cellSize) ** 2 + (y - h.y / cellSize) ** 2;
            if (d2 < minHumanDist2) {
              ok = false;
              break;
            }
          }
          if (!ok) continue;

          if (avoidUnconqueredPins) {
            for (const pin of arenaMask.pins) {
              const d2 = (x - pin.gridX) ** 2 + (y - pin.gridY) ** 2;
              if (d2 < 25) {
                ok = false;
                break;
              }
            }
            if (!ok) continue;
          }

          let minOtherD2 = Infinity;
          for (const other of activeEntities) {
            const d2 = (x - other.x / cellSize) ** 2 + (y - other.y / cellSize) ** 2;
            if (d2 < minOtherD2) minOtherD2 = d2;
          }
          if (minOtherD2 < minOtherD2Required) continue;

          const neutralBonus = territory.grid[idx] === 0 ? 6 : 0;
          const score =
            Math.min(Math.sqrt(minOtherD2), 40) +
            Math.min(territory.wallDist[idx], 12) * 0.3 +
            neutralBonus;
          if (score > scanBestScore) {
            scanBestScore = score;
            scanBestX = x;
            scanBestY = y;
          }
        }
      }

      return scanBestX !== -1 ? { x: scanBestX, y: scanBestY } : null;
    };

    // Fast strided scan first, falling back to full resolution if arena is crowded
    return scanWithStride(2) ?? scanWithStride(1);
  }

  function findSafeOwnedCellForRespawn(entity: Entity): { x: number; y: number } | null {
    const activeRivals = entities.filter((e) => e.alive && e.id !== entity.id);
    const grid = territory.grid;
    const id = entity.id;

    let bestX = -1;
    let bestY = -1;
    let bestScore = -Infinity;

    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const idx = row + x;
        if (grid[idx] !== id) continue;

        // Prefer cells surrounded on all 4 sides by own territory
        const surrounded =
          grid[idx - 1] === id &&
          grid[idx + 1] === id &&
          grid[idx - width] === id &&
          grid[idx + width] === id;

        let minRivalD = 40;
        for (const r of activeRivals) {
          const d = Math.hypot(x - r.x / cellSize, y - r.y / cellSize);
          if (d < minRivalD) minRivalD = d;
        }

        const wd = territory.wallDist[idx];
        const score = (surrounded ? 50 : 0) + Math.min(wd, 10) * 3 + minRivalD;
        if (score > bestScore) {
          bestScore = score;
          bestX = x;
          bestY = y;
        }
      }
    }

    return bestX !== -1 ? { x: bestX, y: bestY } : null;
  }

  // Create bot entities
  const botCount =
    fixtures?.botCountOverride !== undefined
      ? Math.max(0, fixtures.botCountOverride)
      : computeAdaptiveBotCount(
          arenaMask.totalPlayableCells,
          mode,
          arenaMask.metadata.mode,
        );

  for (let b = 0; b < botCount; b++) {
    const id = expectedHumans + b + 1;
    const override = fixtures?.spawnOverrides?.[id];
    let spawnCell: { x: number; y: number } | null = null;

    if (override) {
      spawnCell = { x: override.gridX, y: override.gridY };
    } else {
      const candidate =
        b < arenaMask.botSpawns.length ? arenaMask.botSpawns[b] : null;
      const candidateSafe =
        candidate !== null &&
        isBotSpawnSafeFromHumans(candidate.x, candidate.y) &&
        entities.every((other) => {
          if (!other.alive) return true;
          const minSep = other.isHuman ? 15 : 8;
          const d = Math.hypot(
            candidate.x - other.x / cellSize,
            candidate.y - other.y / cellSize,
          );
          return d >= minSep;
        });

      if (candidate && candidateSafe) {
        spawnCell = { x: candidate.x, y: candidate.y };
      } else {
        spawnCell =
          findSafeSpawnCell(3, 15, false, id, { forBot: true, minOtherEntityDist: 8 }) ??
          findSafeSpawnCell(3, 12, false, id, { forBot: true, minOtherEntityDist: 7 }) ??
          findSafeSpawnCell(3, 8, false, id, { forBot: true, minOtherEntityDist: 6 }) ??
          findSafeSpawnCell(2, 5, false, id, { forBot: true, minOtherEntityDist: 5 });
      }
    }

    const botName = BOT_ARABIC_NAMES[b % BOT_ARABIC_NAMES.length];
    const botColor =
      availableBotColors[b % availableBotColors.length] ??
      DEFAULT_COLOR_PALETTE[(expectedHumans + b) % DEFAULT_COLOR_PALETTE.length];
    const botShape = pickBotAvatarShape(b, humanShapes);

    if (spawnCell) {
      const gx = spawnCell.x;
      const gy = spawnCell.y;
      const angle =
        override?.angle !== undefined
          ? normalizeAngle(override.angle)
          : computeSafeInitialAngle(gx, gy);

      territory.stampBase(id, gx, gy, STARTING_BASE_RADIUS_CELLS);

      const bot: Entity = {
        id,
        isHuman: false,
        playerSlot: null,
        name: botName,
        colorId: botColor,
        shapeId: botShape,
        x: (gx + 0.5) * cellSize,
        y: (gy + 0.5) * cellSize,
        angle,
        targetAngle: angle,
        speed: speedPxPerSec,
        alive: true,
        inTerritory: true,
        trailCells: [],
        ownedCells: 0,
        percent: 0,
        eliminations: 0,
        conqueredPinIds: [],
        livesRemaining: 1,
        invulnerableTimer: 0,
        botState: createInitialBotState(rng, difficulty, gx, gy, angle),
      };

      entities.push(bot);
      entityById.set(id, bot);
    } else {
      // Never spawn a bot inside/adjacent to human territory — wait for a safe respawn spot
      const fallbackPos = arenaMask.botSpawns[b % arenaMask.botSpawns.length];
      const botState = createInitialBotState(
        rng,
        difficulty,
        fallbackPos.x,
        fallbackPos.y,
        0,
      );
      botState.respawnTimer = BOT_RESPAWN_RETRY_DELAY_SEC;

      const bot: Entity = {
        id,
        isHuman: false,
        playerSlot: null,
        name: botName,
        colorId: botColor,
        shapeId: botShape,
        x: (fallbackPos.x + 0.5) * cellSize,
        y: (fallbackPos.y + 0.5) * cellSize,
        angle: 0,
        targetAngle: 0,
        speed: speedPxPerSec,
        alive: false,
        inTerritory: false,
        trailCells: [],
        ownedCells: 0,
        percent: 0,
        eliminations: 0,
        conqueredPinIds: [],
        livesRemaining: 1,
        invulnerableTimer: 0,
        botState,
      };

      entities.push(bot);
      entityById.set(id, bot);
    }
  }

  // Apply any test fixture territory stamps before tick 0
  if (fixtures?.stampBaseAt) {
    for (const stamp of fixtures.stampBaseAt) {
      territory.stampBase(
        stamp.entityId,
        stamp.gridX,
        stamp.gridY,
        stamp.radiusCells ?? STARTING_BASE_RADIUS_CELLS,
      );
    }
  }

  function syncOwnershipStats(): void {
    const denom = Math.max(1, territory.totalPlayableCells);
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      e.ownedCells = e.alive ? territory.getOwnedCount(e.id) : 0;
      e.percent = Number(((e.ownedCells / denom) * 100).toFixed(2));
    }
  }

  syncOwnershipStats();

  // Match runtime state
  let phase: MatchPhase = 'PLAYING';
  let phaseBeforePause: MatchPhase = 'PLAYING';
  let tick = 0;
  let elapsedSec = 0;
  let accumulator = 0;
  let phaseDelayRemaining = 0;
  let pendingTerminalPhase: 'GAME_OVER' | 'ROUND_OVER' | null = null;
  let pendingWinnerSlot: PlayerSlot | null = null;
  let victoryStars: 1 | 2 | 3 | null = null;
  let botRespawnsPaused = false;

  // Reusable scratch buffers for zero-GC ticks
  const activeIdScratch: number[] = [];
  const prevCellsX = new Int32Array(entities.length);
  const prevCellsY = new Int32Array(entities.length);
  const currCellsX = new Int32Array(entities.length);
  const currCellsY = new Int32Array(entities.length);
  const movedMask = new Uint8Array(entities.length);

  function computeVictoryStars(human: Entity): 1 | 2 | 3 {
    const totalPins = arenaMask.pins.length;
    const conqueredCount = human.conqueredPinIds.length;
    const pinRatio = totalPins > 0 ? conqueredCount / totalPins : 1;
    const allPinsConquered = totalPins > 0 && conqueredCount >= totalPins;
    const wonByArea = human.percent >= victoryPercent;

    if ((allPinsConquered && human.percent >= 60) || (wonByArea && pinRatio >= 0.85)) {
      return 3;
    }
    if ((wonByArea && pinRatio >= 0.6) || (allPinsConquered && human.percent >= 45)) {
      return 2;
    }
    return 1;
  }

  function build2PScores(): PlayerRoundScore[] {
    return entities
      .filter((e) => e.isHuman && e.playerSlot !== null)
      .map((h) => ({
        slot: h.playerSlot!,
        entityId: h.id,
        name: h.name,
        alive: h.alive,
        percent: h.alive ? h.percent : (preDeathPercent.get(h.id) ?? 0),
        ownedCells: h.alive ? h.ownedCells : (preDeathOwned.get(h.id) ?? 0),
        eliminations: h.eliminations,
        conqueredPinIds: [...h.conqueredPinIds],
      }));
  }

  function resolve2PWinnerSlot(): PlayerSlot | null {
    if (pendingWinnerSlot !== null) return pendingWinnerSlot;
    const humans = entities.filter((e) => e.isHuman && e.playerSlot !== null);
    const aliveHumans = humans.filter((h) => h.alive);
    if (aliveHumans.length === 1) {
      return aliveHumans[0].playerSlot!;
    }
    if (humans.length === 2) {
      const p1Owned = humans[0].alive
        ? humans[0].ownedCells
        : (preDeathOwned.get(humans[0].id) ?? 0);
      const p2Owned = humans[1].alive
        ? humans[1].ownedCells
        : (preDeathOwned.get(humans[1].id) ?? 0);
      if (p1Owned > p2Owned) return humans[0].playerSlot!;
      if (p2Owned > p1Owned) return humans[1].playerSlot!;
    }
    return null;
  }

  function checkPinConquestsAndVictory(human: Entity, events: GameEvent[]): void {
    if (!human.isHuman || !human.alive || phase !== 'PLAYING') return;

    // Permanently award any arena pin whose grid cell is now owned by this human
    for (let i = 0; i < arenaMask.pins.length; i++) {
      const pin = arenaMask.pins[i];
      if (human.conqueredPinIds.includes(pin.id)) continue;
      const pinIdx = pin.gridY * width + pin.gridX;
      if (territory.grid[pinIdx] === human.id) {
        human.conqueredPinIds.push(pin.id);
        events.push({
          type: 'PIN_CONQUERED',
          entityId: human.id,
          pinId: pin.id,
          nameAr: pin.nameAr,
          kind: pin.kind,
          x: pin.worldX,
          y: pin.worldY,
        });
      }
    }

    const allPinsConquered =
      arenaMask.pins.length > 0 &&
      human.conqueredPinIds.length >= arenaMask.pins.length;
    const reachedVictoryArea = human.percent >= victoryPercent;

    if (reachedVictoryArea || allPinsConquered) {
      if (mode === '1p') {
        phase = 'VICTORY';
        victoryStars = computeVictoryStars(human);
        events.push({
          type: 'VICTORY',
          stars: victoryStars,
          percent: human.percent,
          conqueredPinIds: [...human.conqueredPinIds],
        });
      } else {
        phase = 'ROUND_OVER_DELAY';
        phaseDelayRemaining = ROUND_OVER_DELAY_SEC;
        pendingTerminalPhase = 'ROUND_OVER';
        pendingWinnerSlot = human.playerSlot;
      }
    }
  }

  function respawnHumanInSameMatch(
    victim: Entity,
    keepOwnedTerritory: boolean,
    nextLives: number,
    events: GameEvent[],
  ): void {
    let respawnCell: { x: number; y: number } | null = null;

    if (keepOwnedTerritory) {
      respawnCell = findSafeOwnedCellForRespawn(victim);
    }

    if (!respawnCell) {
      respawnCell =
        findSafeSpawnCell(4, 12, true, victim.id, {
          avoidOtherHumansTerritory: true,
          minOtherEntityDist: 8,
        }) ??
        findSafeSpawnCell(4, 6, true, victim.id, {
          avoidOtherHumansTerritory: true,
          minOtherEntityDist: 6,
        }) ??
        findSafeSpawnCell(3, 4, false, victim.id, {
          avoidOtherHumansTerritory: true,
          minOtherEntityDist: 4,
        }) ??
        findSafeSpawnCell(3, 0, false, victim.id, {
          minOtherEntityDist: 2,
        }) ??
        findSafeSpawnCell(2, 0, false, victim.id, {
          minOtherEntityDist: 0,
        }) ??
        arenaMask.humanSpawns[(victim.playerSlot ?? 1) - 1] ??
        arenaMask.humanSpawns[0];

      territory.stampBase(
        victim.id,
        respawnCell.x,
        respawnCell.y,
        STARTING_BASE_RADIUS_CELLS,
      );
      syncOwnershipStats();
    }

    const safeAngle = computeSafeInitialAngle(respawnCell.x, respawnCell.y);
    victim.alive = true;
    victim.livesRemaining = nextLives;
    victim.x = (respawnCell.x + 0.5) * cellSize;
    victim.y = (respawnCell.y + 0.5) * cellSize;
    victim.angle = safeAngle;
    victim.targetAngle = safeAngle;
    victim.inTerritory = true;
    victim.invulnerableTimer = RESPAWN_INVULN_SEC;
    const entityIdx = entities.indexOf(victim);
    if (entityIdx >= 0) {
      movedMask[entityIdx] = 0;
    }
    if (victim.botState) {
      victim.botState.homeCellX = respawnCell.x;
      victim.botState.homeCellY = respawnCell.y;
      victim.botState.desiredAngle = safeAngle;
      victim.botState.state = 'EXPAND';
    }

    events.push({
      type: 'PLAYER_RESPAWN',
      entityId: victim.id,
      livesRemaining: victim.livesRemaining,
      x: victim.x,
      y: victim.y,
    });
  }

  function eliminateEntity(
    victim: Entity,
    killer: Entity | null,
    reason: EliminationReason,
    events: GameEvent[],
  ): void {
    if (!victim.alive) return;

    // Record pre-death metrics for scoring telemetry
    preDeathPercent.set(victim.id, victim.percent);
    preDeathOwned.set(victim.id, victim.ownedCells);

    if (killer && killer.id !== victim.id) {
      killer.eliminations++;
    }

    // Kids Mode Easy extra-life protection (1P Easy starts with 3 lives; keeps owned territory)
    if (victim.isHuman && victim.livesRemaining > 1) {
      const nextLives = victim.livesRemaining - 1;
      territory.clearTrail(victim.id, victim.trailCells);
      territory.recountAll();
      syncOwnershipStats();

      const hasEnoughTerritory =
        reason !== 'zero_territory' &&
        victim.ownedCells >= MIN_OWNED_CELLS_FOR_IN_TERRITORY_RESPAWN;

      respawnHumanInSameMatch(victim, hasEnoughTerritory, nextLives, events);
      return;
    }

    const deathX = victim.x;
    const deathY = victim.y;

    // Instant Same-Match Human Respawn: never end the match for other players or bots!
    if (victim.isHuman) {
      territory.clearEntity(victim.id, victim.trailCells);
      syncOwnershipStats();

      events.push({
        type: 'ELIMINATION',
        victimId: victim.id,
        killerId: killer && killer.id !== victim.id ? killer.id : null,
        reason,
        x: deathX,
        y: deathY,
      });

      // Immediately jump back into the SAME ongoing match with a fresh base & invulnerability shield,
      // strictly preserving conqueredPinIds and keeping everyone else's match running uninterrupted.
      respawnHumanInSameMatch(victim, false, initialHumanLives, events);
      return;
    }

    // Bot elimination: clear bot territory/trail and schedule safe bot respawn
    victim.alive = false;
    territory.clearEntity(victim.id, victim.trailCells);
    syncOwnershipStats();

    events.push({
      type: 'ELIMINATION',
      victimId: victim.id,
      killerId: killer && killer.id !== victim.id ? killer.id : null,
      reason,
      x: deathX,
      y: deathY,
    });

    if (victim.botState) {
      victim.botState.respawnTimer = BOT_RESPAWN_DELAY_SEC;
    }
  }

  function tryRespawnBot(bot: Entity): void {
    if (!bot.botState) return;
    const spawn =
      findSafeSpawnCell(3, 15, false, bot.id, { forBot: true, minOtherEntityDist: 8 }) ??
      findSafeSpawnCell(3, 10, false, bot.id, { forBot: true, minOtherEntityDist: 6 }) ??
      findSafeSpawnCell(2, 6, false, bot.id, { forBot: true, minOtherEntityDist: 5 });

    if (!spawn) {
      bot.botState.respawnTimer = BOT_RESPAWN_RETRY_DELAY_SEC;
      return;
    }

    const angle = computeSafeInitialAngle(spawn.x, spawn.y);
    territory.stampBase(bot.id, spawn.x, spawn.y, STARTING_BASE_RADIUS_CELLS);
    bot.alive = true;
    bot.x = (spawn.x + 0.5) * cellSize;
    bot.y = (spawn.y + 0.5) * cellSize;
    bot.angle = angle;
    bot.targetAngle = angle;
    bot.inTerritory = true;
    bot.trailCells.length = 0;
    bot.invulnerableTimer = RESPAWN_INVULN_SEC * 0.5;
    bot.botState = createInitialBotState(rng, difficulty, spawn.x, spawn.y, angle);
    syncOwnershipStats();
  }

  function isPlayableWorldPos(wx: number, wy: number): boolean {
    if (wx < 0 || wx >= worldSize || wy < 0 || wy >= worldSize) {
      return false;
    }
    const cx = Math.floor(wx / cellSize);
    const cy = Math.floor(wy / cellSize);
    return territory.inBounds(cx, cy) && territory.grid[cy * width + cx] !== WALL_CELL;
  }

  const BOUNDARY_SLIDE_ANGLES = [
    0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.4, -1.4,
  ] as const;

  function stepFixedTick(events: GameEvent[]): void {
    if (
      phase === 'PAUSED' ||
      phase === 'ROUND_OVER' ||
      phase === 'GAME_OVER' ||
      phase === 'VICTORY'
    ) {
      return;
    }

    if (phase === 'ROUND_OVER_DELAY') {
      // Strictly freeze all entity movement, AI, captures, and collisions during celebration beat
      phaseDelayRemaining = Math.max(0, phaseDelayRemaining - FIXED_DT);
      if (phaseDelayRemaining <= 1e-6) {
        phaseDelayRemaining = 0;
        if (pendingTerminalPhase === 'ROUND_OVER') {
          const winnerSlot = resolve2PWinnerSlot();
          pendingWinnerSlot = winnerSlot;
          phase = 'ROUND_OVER';
          events.push({
            type: 'ROUND_OVER',
            winnerSlot,
            scores: build2PScores(),
          });
        } else {
          phase = 'GAME_OVER';
        }
      }
      return;
    }

    // phase === 'PLAYING'
    tick++;
    elapsedSec += FIXED_DT;

    // Check if bot respawns should pause (any human > 85%)
    botRespawnsPaused = entities.some(
      (e) => e.isHuman && e.alive && e.percent > BOT_RESPAWN_PAUSE_PERCENT,
    );

    // 1. Update timers, AI steering, and bot respawns
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e.alive) {
        if (!e.isHuman && e.botState && !botRespawnsPaused) {
          e.botState.respawnTimer -= FIXED_DT;
          if (e.botState.respawnTimer <= 0) {
            tryRespawnBot(e);
          }
        }
        continue;
      }

      if (e.invulnerableTimer > 0) {
        e.invulnerableTimer = Math.max(0, e.invulnerableTimer - FIXED_DT);
      }

      if (e.isHuman) {
        const manual = e.playerSlot !== null ? manualInputs.get(e.playerSlot) : null;
        if (manual) {
          if ('targetAngle' in manual) {
            e.targetAngle = normalizeAngle(manual.targetAngle);
          } else if (Math.hypot(manual.dx, manual.dy) > 1e-6) {
            e.targetAngle = Math.atan2(manual.dy, manual.dx);
          }
        } else if (config.humanAutopilot && e.botState) {
          updateBotAI(e, entities, territory, cellSize, 'medium', FIXED_DT, rng);
        }
      } else {
        updateBotAI(e, entities, territory, cellSize, difficulty, FIXED_DT, rng);
      }
    }

    // 2. Phase A: Simultaneous movement & border-friendly wall hitbox check
    movedMask.fill(0);

    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e.alive) continue;

      prevCellsX[i] = Math.floor(e.x / cellSize);
      prevCellsY[i] = Math.floor(e.y / cellSize);

      // Steering with capped turn rate
      const maxTurn = e.isHuman
        ? (config.humanAutopilot && !manualInputs.get(e.playerSlot!)
            ? autopilotTurnRateRad
            : humanTurnRateRad) * FIXED_DT
        : botTurnRateRad * FIXED_DT;

      const diff = angleDiff(e.angle, e.targetAngle);
      if (Math.abs(diff) <= maxTurn) {
        e.angle = e.targetAngle;
      } else {
        e.angle = normalizeAngle(e.angle + Math.sign(diff) * maxTurn);
      }

      // Continuous motion with smooth boundary sliding/clamping (NEVER kills on WALL/border)
      const prevX = e.x;
      const prevY = e.y;
      const stepDist = e.speed * FIXED_DT;
      const stepDx = Math.cos(e.angle) * stepDist;
      const stepDy = Math.sin(e.angle) * stepDist;
      const nextX = prevX + stepDx;
      const nextY = prevY + stepDy;

      if (isPlayableWorldPos(nextX, nextY)) {
        e.x = nextX;
        e.y = nextY;
      } else {
        const canSlideX = isPlayableWorldPos(nextX, prevY);
        const canSlideY = isPlayableWorldPos(prevX, nextY);

        if (canSlideX && (!canSlideY || Math.abs(stepDx) >= Math.abs(stepDy))) {
          const boostDx =
            stepDx !== 0
              ? Math.sign(stepDx) * Math.max(Math.abs(stepDx), stepDist * 0.65)
              : 0;
          e.x = isPlayableWorldPos(prevX + boostDx, prevY) ? prevX + boostDx : nextX;
          e.y = prevY;
        } else if (canSlideY) {
          const boostDy =
            stepDy !== 0
              ? Math.sign(stepDy) * Math.max(Math.abs(stepDy), stepDist * 0.65)
              : 0;
          e.x = prevX;
          e.y = isPlayableWorldPos(prevX, prevY + boostDy) ? prevY + boostDy : nextY;
        } else {
          // Corner / diagonal coastline: slide along the best playable tangent deflection
          let slidX = prevX;
          let slidY = prevY;
          let bestWallDist = -1;

          for (const scale of [0.85, 0.45]) {
            for (let k = 0; k < BOUNDARY_SLIDE_ANGLES.length; k++) {
              const candAngle = e.angle + BOUNDARY_SLIDE_ANGLES[k];
              const cxPos = prevX + Math.cos(candAngle) * stepDist * scale;
              const cyPos = prevY + Math.sin(candAngle) * stepDist * scale;
              if (!isPlayableWorldPos(cxPos, cyPos)) continue;
              const gx = Math.floor(cxPos / cellSize);
              const gy = Math.floor(cyPos / cellSize);
              const wd = territory.wallDist[gy * width + gx];
              if (wd > bestWallDist) {
                bestWallDist = wd;
                slidX = cxPos;
                slidY = cyPos;
              }
            }
            if (bestWallDist !== -1) break;
          }

          e.x = slidX;
          e.y = slidY;
        }
      }

      const cx = Math.floor(e.x / cellSize);
      const cy = Math.floor(e.y / cellSize);
      currCellsX[i] = cx;
      currCellsY[i] = cy;
      movedMask[i] = 1;
    }

    // 3. Phase B: Order-independent Head-On Collisions (< 2 * headRadius) BEFORE trail-cut
    if (phase === 'PLAYING') {
      const headDist2 = headCollisionDistPx * headCollisionDistPx;
      for (let i = 0; i < entities.length; i++) {
        const a = entities[i];
        if (!a.alive || a.invulnerableTimer > 0) continue;

        for (let j = i + 1; j < entities.length; j++) {
          const b = entities[j];
          if (!b.alive || b.invulnerableTimer > 0) continue;

          const dx = a.x - b.x;
          const dy = a.y - b.y;
          if (dx * dx + dy * dy >= headDist2) continue;

          const aCellX = Math.floor(a.x / cellSize);
          const aCellY = Math.floor(a.y / cellSize);
          const bCellX = Math.floor(b.x / cellSize);
          const bCellY = Math.floor(b.y / cellSize);
          const midCellX = Math.floor(((a.x + b.x) * 0.5) / cellSize);
          const midCellY = Math.floor(((a.y + b.y) * 0.5) / cellSize);

          const aCellOwner = territory.inBounds(aCellX, aCellY)
            ? territory.grid[aCellY * width + aCellX]
            : WALL_CELL;
          const bCellOwner = territory.inBounds(bCellX, bCellY)
            ? territory.grid[bCellY * width + bCellX]
            : WALL_CELL;
          const midOwner = territory.inBounds(midCellX, midCellY)
            ? territory.grid[midCellY * width + midCellX]
            : WALL_CELL;

          const aDefending =
            (aCellOwner === a.id && bCellOwner !== b.id) ||
            (midOwner === a.id && bCellOwner !== b.id);
          const bDefending =
            (bCellOwner === b.id && aCellOwner !== a.id) ||
            (midOwner === b.id && aCellOwner !== a.id);

          if (aDefending && !bDefending) {
            eliminateEntity(b, a, 'head_on', events);
          } else if (bDefending && !aDefending) {
            eliminateEntity(a, b, 'head_on', events);
          } else if (a.ownedCells > b.ownedCells) {
            eliminateEntity(b, a, 'head_on', events);
          } else if (b.ownedCells > a.ownedCells) {
            eliminateEntity(a, b, 'head_on', events);
          } else {
            // Equal territory: mutual elimination
            eliminateEntity(a, b, 'head_on', events);
            eliminateEntity(b, a, 'head_on', events);
          }
        }
      }
    }

    // 4. Phase C: Trail collision checks, Bresenham trail stamping, and Hybrid Flood Fill captures
    for (let i = 0; i < entities.length; i++) {
      if (phase !== 'PLAYING') break;
      if (!movedMask[i]) continue;
      const e = entities[i];
      if (!e.alive) continue;

      const stepCount = territory.traceBresenham(
        prevCellsX[i],
        prevCellsY[i],
        currCellsX[i],
        currCellsY[i],
      );
      const startIndex = stepCount > 1 ? 1 : 0;

      for (let s = startIndex; s < stepCount; s++) {
        if (!e.alive || phase !== 'PLAYING') break;
        const idx = territory.getBresenhamCell(s);

        if (territory.grid[idx] === WALL_CELL) {
          // Safe boundary interaction: skip any corner WALL cell grazed by Bresenham
          continue;
        }

        // Check rival trail collision BEFORE writing trailGrid
        const existingTrailOwner = territory.trailGrid[idx];
        if (existingTrailOwner !== 0 && existingTrailOwner !== e.id) {
          const rival = entityById.get(existingTrailOwner);
          if (rival && rival.alive && rival.invulnerableTimer <= 0) {
            eliminateEntity(rival, e, 'rival_trail', events);
          }
        }

        if (territory.grid[idx] === e.id) {
          // Inside own territory
          if (e.trailCells.length > 0) {
            activeIdScratch.length = 0;
            for (let k = 0; k < entities.length; k++) {
              if (entities[k].alive) activeIdScratch.push(entities[k].id);
            }

            const prevPercent = e.percent;
            const captureRes = territory.captureTerritory(
              e.id,
              e.trailCells,
              activeIdScratch,
            );
            syncOwnershipStats();

            if (captureRes.cellsGained > 0) {
              events.push({
                type: 'CAPTURE',
                entityId: e.id,
                cellsGained: captureRes.cellsGained,
                percentGained: Number(
                  Math.max(0, e.percent - prevPercent).toFixed(2),
                ),
                x: e.x,
                y: e.y,
              });
            }

            // Eliminate rivals whose exposed trails were covered by this capture
            for (let r = 0; r < captureRes.capturedRivalTrailIds.length; r++) {
              const rival = entityById.get(captureRes.capturedRivalTrailIds[r]);
              if (rival && rival.alive && rival.invulnerableTimer <= 0) {
                eliminateEntity(rival, e, 'rival_trail', events);
              }
            }

            // Eliminate living entities whose territory dropped to 0 (skip if already respawned with fresh base!)
            for (let z = 0; z < captureRes.zeroTerritoryEntityIds.length; z++) {
              const victim = entityById.get(captureRes.zeroTerritoryEntityIds[z]);
              if (
                victim &&
                victim.alive &&
                victim.invulnerableTimer <= 0 &&
                territory.getOwnedCount(victim.id) === 0
              ) {
                eliminateEntity(victim, e, 'zero_territory', events);
              }
            }

            if (e.isHuman) {
              checkPinConquestsAndVictory(e, events);
            }
          }
          e.inTerritory = true;
        } else {
          // Outside own territory: crossing own active trail NEVER eliminates the player.
          // Keep trail active until closing back into owned territory (capturing area) or rival cut.
          e.inTerritory = false;
          const lastTrailCell =
            e.trailCells.length > 0
              ? e.trailCells[e.trailCells.length - 1]
              : -1;

          if (idx !== lastTrailCell) {
            const curTrail = territory.trailGrid[idx];
            if (curTrail === 0) {
              e.trailCells.push(idx);
              territory.writeTrailCell(e.id, idx);
            } else if (curTrail !== e.id && !e.trailCells.includes(idx)) {
              e.trailCells.push(idx);
            }
          }
        }
      }
    }
  }

  return {
    arenaMask,
    territory,

    setHumanInput(slot: PlayerSlot, input: HumanInput): void {
      if (input === null) {
        manualInputs.delete(slot);
      } else {
        manualInputs.set(slot, input);
      }
    },

    step(dtSeconds: number): GameEvent[] {
      const isInactive = (): boolean =>
        phase === 'PAUSED' ||
        phase === 'ROUND_OVER' ||
        phase === 'GAME_OVER' ||
        phase === 'VICTORY';

      if (isInactive()) {
        return [];
      }

      const clampedDt = Math.max(0, Math.min(dtSeconds, MAX_FRAME_DT));
      accumulator += clampedDt;
      const events: GameEvent[] = [];

      while (accumulator >= FIXED_DT - 1e-9) {
        accumulator = Math.max(0, accumulator - FIXED_DT);
        stepFixedTick(events);
        if (isInactive()) {
          accumulator = 0;
          break;
        }
      }

      return events;
    },

    pause(): void {
      if (phase === 'PLAYING' || phase === 'ROUND_OVER_DELAY') {
        phaseBeforePause = phase;
        phase = 'PAUSED';
      }
    },

    resume(): void {
      if (phase === 'PAUSED') {
        phase = phaseBeforePause;
      }
    },

    getPhase(): MatchPhase {
      return phase;
    },

    getTick(): number {
      return tick;
    },

    getElapsedSec(): number {
      return elapsedSec;
    },

    getEntities(): readonly Entity[] {
      return entities;
    },

    getEntityById(id: number): Entity | undefined {
      return entityById.get(id);
    },

    getHuman(slot: PlayerSlot): Entity | undefined {
      return entities.find((e) => e.isHuman && e.playerSlot === slot);
    },

    getSnapshot(): EngineSnapshot {
      return {
        phase,
        tick,
        elapsedSec,
        phaseDelayRemaining,
        winnerSlot: pendingWinnerSlot,
        victoryStars,
        botRespawnsPaused,
        entities,
        grid: territory.grid,
        trailGrid: territory.trailGrid,
        dirty: territory.dirty,
      };
    },
  };
}
