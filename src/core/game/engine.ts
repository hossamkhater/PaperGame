import { NEUTRAL_CELL, WALL_CELL, type ArenaMask } from '../map/arenaMask';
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
  computeAttemptPercent,
  computeAttemptStars,
  DEFAULT_COLOR_PALETTE,
  FIXED_DT,
  HEAD_RADIUS_CELLS,
  HUMAN_TURN_RATE_DEG,
  MAX_FRAME_DT,
  RESPAWN_INVULN_SEC,
  ROUND_OVER_DELAY_SEC,
  STARTING_BASE_RADIUS_CELLS,
  VICTORY_PERCENT_EPSILON,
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
  VictoryType,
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
  getPreDeathAttemptPercent(): number | null;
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

  const initialBankedPercent =
    mode === '1p'
      ? Math.max(0, Math.min(100, Number.isFinite(config.initialBankedPercent) ? config.initialBankedPercent! : 0))
      : 0;
  const priorAttempts =
    mode === '1p'
      ? Math.max(0, Math.floor(Number.isFinite(config.priorAttempts) ? config.priorAttempts! : 0))
      : 0;

  const validPinIdSet = new Set(arenaMask.pins.map((p) => p.id));
  const preConqueredPinIds: string[] = [];
  if (mode === '1p' && config.initialConqueredPinIds) {
    for (let i = 0; i < config.initialConqueredPinIds.length; i++) {
      const pid = config.initialConqueredPinIds[i];
      if (validPinIdSet.has(pid) && !preConqueredPinIds.includes(pid)) {
        preConqueredPinIds.push(pid);
      }
    }
  }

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

    const startingBaseCells = territory.stampBase(
      id,
      gx,
      gy,
      STARTING_BASE_RADIUS_CELLS,
    );

    const slotStateOverride =
      mode === '2p'
        ? fixtures?.initialPlayerStateOverrides?.[setup.slot]
        : undefined;
    const entityInitialBanked =
      mode === '1p'
        ? initialBankedPercent
        : Math.max(
            0,
            Math.min(
              100,
              Number.isFinite(slotStateOverride?.bankedPercent)
                ? slotStateOverride!.bankedPercent!
                : 0,
            ),
          );
    const entityInitialPins: string[] = [];
    if (mode === '1p') {
      entityInitialPins.push(...preConqueredPinIds);
    } else if (slotStateOverride?.conqueredPinIds) {
      for (let p = 0; p < slotStateOverride.conqueredPinIds.length; p++) {
        const pid = slotStateOverride.conqueredPinIds[p];
        if (validPinIdSet.has(pid) && !entityInitialPins.includes(pid)) {
          entityInitialPins.push(pid);
        }
      }
    }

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
      startingBaseCells,
      ownedCells: 0,
      percent: 0,
      attemptPercent: 0,
      bankedPercent: entityInitialBanked,
      attempts: 0,
      eliminations: 0,
      conqueredPinIds: entityInitialPins,
      attemptNewPinIds: [],
      invulnerableTimer: Math.max(
        0,
        fixtures?.initialInvulnerableSec?.[id] ?? config.initialSpawnShieldSec ?? 0,
      ),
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

      const botBaseCells = territory.stampBase(
        id,
        gx,
        gy,
        STARTING_BASE_RADIUS_CELLS,
      );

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
        startingBaseCells: botBaseCells,
        ownedCells: 0,
        percent: 0,
        attemptPercent: 0,
        bankedPercent: 0,
        attempts: 0,
        eliminations: 0,
        conqueredPinIds: [],
        attemptNewPinIds: [],
        invulnerableTimer: Math.max(0, fixtures?.initialInvulnerableSec?.[id] ?? 0),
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
        startingBaseCells: 0,
        ownedCells: 0,
        percent: 0,
        attemptPercent: 0,
        bankedPercent: 0,
        attempts: 0,
        eliminations: 0,
        conqueredPinIds: [],
        attemptNewPinIds: [],
        invulnerableTimer: Math.max(0, fixtures?.initialInvulnerableSec?.[id] ?? 0),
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

  // Match runtime state
  let phase: MatchPhase = 'PLAYING';
  let phaseBeforePause: MatchPhase = 'PLAYING';
  let tick = 0;
  let elapsedSec = 0;
  let accumulator = 0;
  let phaseDelayRemaining = 0;
  let pendingTerminalPhase: 'GAME_OVER' | 'ROUND_OVER' | 'VICTORY' | null = null;
  let pendingWinnerId: number | null = null;
  let pendingWinnerSlot: PlayerSlot | null = null;
  let pendingIsDraw = false;
  let victoryStars: 1 | 2 | 3 | null = null;
  let botRespawnsPaused = false;
  let preDeathAttemptPercent: number | null = null;
  let lastEliminationReason: EliminationReason | null = null;

  // 1P Deferred Cumulative Victory state
  const wasAlreadyConquered = mode === '1p' ? Boolean(config.wasAlreadyConquered) : false;
  let attemptPeakPercent = 0;
  let cumulativeCreditSecured =
    mode === '1p' ? initialBankedPercent >= VICTORY_PERCENT_EPSILON : false;
  let conquestReadyInAttempt = false;
  let victoryType: VictoryType | null = null;

  function syncOwnershipStats(): void {
    const denom = Math.max(1, territory.totalPlayableCells);
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      e.ownedCells = e.alive ? territory.getOwnedCount(e.id) : 0;
      e.percent = Number(((e.ownedCells / denom) * 100).toFixed(2));
      e.attemptPercent = e.alive
        ? computeAttemptPercent(
            e.ownedCells,
            e.startingBaseCells,
            territory.totalPlayableCells,
          )
        : 0;

      if (mode === '1p' && phase === 'PLAYING' && e.isHuman && e.playerSlot === 1 && e.alive) {
        if (e.attemptPercent > attemptPeakPercent) {
          attemptPeakPercent = e.attemptPercent;
        }
        if (
          !cumulativeCreditSecured &&
          Math.min(100, initialBankedPercent + e.attemptPercent) >= VICTORY_PERCENT_EPSILON
        ) {
          cumulativeCreditSecured = true;
        }
      }
    }
  }

  syncOwnershipStats();

  // Reusable scratch buffers for zero-GC ticks
  const activeIdScratch: number[] = [];
  const prevCellsX = new Int32Array(entities.length);
  const prevCellsY = new Int32Array(entities.length);
  const currCellsX = new Int32Array(entities.length);
  const currCellsY = new Int32Array(entities.length);
  const movedMask = new Uint8Array(entities.length);

  function build2PScores(): PlayerRoundScore[] {
    return entities
      .filter((e) => e.isHuman && e.playerSlot !== null)
      .map((h) => {
        const liveAttempt = h.alive ? h.attemptPercent : 0;
        const totalProgress = Math.min(100, h.bankedPercent + liveAttempt);
        return {
          slot: h.playerSlot!,
          entityId: h.id,
          name: h.name,
          alive: h.alive,
          percent: h.alive ? h.percent : (preDeathPercent.get(h.id) ?? 0),
          ownedCells: h.alive ? h.ownedCells : (preDeathOwned.get(h.id) ?? 0),
          bankedPercent: h.bankedPercent,
          totalProgress,
          attempts: h.attempts,
          eliminations: h.eliminations,
          conqueredPinIds: [...h.conqueredPinIds],
        };
      });
  }

  function resolve2PWinnerSlot(): PlayerSlot | null {
    if (pendingIsDraw) return null;
    if (pendingWinnerSlot !== null) return pendingWinnerSlot;
    const humans = entities.filter((e) => e.isHuman && e.playerSlot !== null);
    if (humans.length === 2) {
      const p1Total = Math.min(100, humans[0].bankedPercent + humans[0].attemptPercent);
      const p2Total = Math.min(100, humans[1].bankedPercent + humans[1].attemptPercent);
      if (p1Total > p2Total) return humans[0].playerSlot!;
      if (p2Total > p1Total) return humans[1].playerSlot!;
    }
    return null;
  }

  function hasLiveTrailInDisk(cx: number, cy: number, radiusCells: number): boolean {
    const rCeil = Math.ceil(radiusCells);
    const r2 = radiusCells * radiusCells;
    for (let dy = -rCeil; dy <= rCeil; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= height) continue;
      const row = ny * width;
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        if (dx * dx + dy * dy > r2) continue;
        const nx = cx + dx;
        if (nx < 0 || nx >= width) continue;
        if (territory.trailGrid[row + nx] !== 0) return true;
      }
    }
    return false;
  }

  function hasOwnerInDisk(
    cx: number,
    cy: number,
    radiusCells: number,
    ownerSet: ReadonlySet<number>,
  ): boolean {
    if (ownerSet.size === 0) return false;
    const rCeil = Math.ceil(radiusCells);
    const r2 = radiusCells * radiusCells;
    for (let dy = -rCeil; dy <= rCeil; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= height) continue;
      const row = ny * width;
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        if (dx * dx + dy * dy > r2) continue;
        const nx = cx + dx;
        if (nx < 0 || nx >= width) continue;
        const owner = territory.grid[row + nx];
        if (owner !== 0 && owner !== WALL_CELL && ownerSet.has(owner)) return true;
      }
    }
    return false;
  }

  /**
   * Bounded 3-tier deterministic safe-spawn fallback ladder for 2P continuous human respawn.
   * Guarantees zero unbounded loops and strictly avoids spawning on any active live trail.
   */
  function findSafe2PHumanRespawnCell(victimId: number): { x: number; y: number } {
    const otherHumanIds = new Set<number>();
    const botIds = new Set<number>();
    const otherHumans: Entity[] = [];
    const activeEntities: Entity[] = [];

    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e.alive || e.id === victimId) continue;
      activeEntities.push(e);
      if (e.isHuman) {
        otherHumanIds.add(e.id);
        otherHumans.push(e);
      } else {
        botIds.add(e.id);
      }
    }

    const humanBufferTier1 = STARTING_BASE_RADIUS_CELLS + 2;
    const botBufferTier1 = STARTING_BASE_RADIUS_CELLS + 1;
    const trailBufferTier1 = STARTING_BASE_RADIUS_CELLS + 1;

    // Tier 1 (Preferred): clear of other human + buffer, bots + buffer, and all live trails
    const runTier1 = (stride: number): { x: number; y: number } | null => {
      let bestX = -1;
      let bestY = -1;
      let bestScore = -Infinity;
      for (let y = 2; y < height - 2; y += stride) {
        const row = y * width;
        for (let x = 2; x < width - 2; x += stride) {
          const idx = row + x;
          if (territory.grid[idx] === WALL_CELL || territory.wallDist[idx] < 3) continue;
          if (territory.trailGrid[idx] !== 0) continue;
          if (hasLiveTrailInDisk(x, y, trailBufferTier1)) continue;
          if (hasOwnerInDisk(x, y, humanBufferTier1, otherHumanIds)) continue;
          if (hasOwnerInDisk(x, y, botBufferTier1, botIds)) continue;

          let ok = true;
          let minActiveD2 = Infinity;
          for (let k = 0; k < activeEntities.length; k++) {
            const other = activeEntities[k];
            const d2 = (x - other.x / cellSize) ** 2 + (y - other.y / cellSize) ** 2;
            const minReq = other.isHuman ? 100 : 36;
            if (d2 < minReq) {
              ok = false;
              break;
            }
            if (d2 < minActiveD2) minActiveD2 = d2;
          }
          if (!ok) continue;

          const neutralBonus = territory.grid[idx] === 0 ? 6 : 0;
          const distTerm = Number.isFinite(minActiveD2) ? Math.min(Math.sqrt(minActiveD2), 45) : 45;
          const score = distTerm + Math.min(territory.wallDist[idx], 12) * 0.3 + neutralBonus;
          if (score > bestScore) {
            bestScore = score;
            bestX = x;
            bestY = y;
          }
        }
      }
      return bestX !== -1 ? { x: bestX, y: bestY } : null;
    };

    const tier1 = runTier1(2) ?? runTier1(1);
    if (tier1) return tier1;

    // Tier 2 (Crowded Map Fallback): relax bot territory/buffers while strictly excluding
    // other living human's territory + buffer and all active live trails
    const humanBufferTier2 = STARTING_BASE_RADIUS_CELLS + 1;
    const trailBufferTier2 = STARTING_BASE_RADIUS_CELLS;

    const runTier2 = (minWallDist: number, stride: number): { x: number; y: number } | null => {
      let bestX = -1;
      let bestY = -1;
      let bestScore = -Infinity;
      for (let y = 1; y < height - 1; y += stride) {
        const row = y * width;
        for (let x = 1; x < width - 1; x += stride) {
          const idx = row + x;
          if (territory.grid[idx] === WALL_CELL || territory.wallDist[idx] < minWallDist) continue;
          if (territory.trailGrid[idx] !== 0) continue;
          if (hasLiveTrailInDisk(x, y, trailBufferTier2)) continue;
          if (hasOwnerInDisk(x, y, humanBufferTier2, otherHumanIds)) continue;

          let minHumanD2 = Infinity;
          for (let k = 0; k < otherHumans.length; k++) {
            const h = otherHumans[k];
            const d2 = (x - h.x / cellSize) ** 2 + (y - h.y / cellSize) ** 2;
            if (d2 < minHumanD2) minHumanD2 = d2;
          }
          const distTerm = Number.isFinite(minHumanD2) ? Math.sqrt(minHumanD2) : 60;
          const neutralBonus = territory.grid[idx] === 0 ? 4 : 0;
          const score = distTerm + Math.min(territory.wallDist[idx], 12) * 0.25 + neutralBonus;
          if (score > bestScore) {
            bestScore = score;
            bestX = x;
            bestY = y;
          }
        }
      }
      return bestX !== -1 ? { x: bestX, y: bestY } : null;
    };

    const tier2 = runTier2(2, 2) ?? runTier2(2, 1) ?? runTier2(1, 1);
    if (tier2) return tier2;

    // Tier 3 (Last-Resort Guaranteed Fallback): deterministic scan of all playable cells
    // strictly outside any active live trail, maximizing distance from the other human
    let fallbackX = -1;
    let fallbackY = -1;
    let fallbackScore = -Infinity;

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        if (territory.grid[idx] === WALL_CELL) continue;
        if (territory.trailGrid[idx] !== 0) continue;

        let minHumanD2 = Infinity;
        for (let k = 0; k < otherHumans.length; k++) {
          const h = otherHumans[k];
          const d2 = (x - h.x / cellSize) ** 2 + (y - h.y / cellSize) ** 2;
          if (d2 < minHumanD2) minHumanD2 = d2;
        }
        const distTerm = Number.isFinite(minHumanD2) ? Math.sqrt(minHumanD2) : 60;
        const diskClearOfTrailsBonus = hasLiveTrailInDisk(x, y, STARTING_BASE_RADIUS_CELLS)
          ? 0
          : 10000;
        const notOtherHumanOwnerBonus = otherHumanIds.has(territory.grid[idx]) ? 0 : 1000;
        const score =
          diskClearOfTrailsBonus +
          notOtherHumanOwnerBonus +
          distTerm +
          territory.wallDist[idx] * 0.2;

        if (score > fallbackScore) {
          fallbackScore = score;
          fallbackX = x;
          fallbackY = y;
        }
      }
    }

    if (fallbackX !== -1) {
      return { x: fallbackX, y: fallbackY };
    }
    const defaultAnchor = arenaMask.humanSpawns[0];
    return { x: defaultAnchor.x, y: defaultAnchor.y };
  }

  function getHeadCellIndex(entity: Entity): number {
    const gx = Math.max(0, Math.min(width - 1, Math.floor(entity.x / cellSize)));
    const gy = Math.max(0, Math.min(height - 1, Math.floor(entity.y / cellSize)));
    return gy * width + gx;
  }

  function buildCaptureCanOverwrite(
    attackerId: number,
  ): (idx: number, prevOwner: number) => boolean {
    return (idx: number, prevOwner: number): boolean => {
      if (prevOwner <= 0 || prevOwner === attackerId) return true;
      const owner = entityById.get(prevOwner);
      if (!owner || !owner.alive || owner.invulnerableTimer <= 0) {
        return true;
      }
      if (idx === getHeadCellIndex(owner) || territory.getOwnedCount(owner.id) <= 1) {
        return false;
      }
      return true;
    };
  }

  function buildRespawnOverwriteGuard(
    spawnerId: number,
  ): (idx: number, prevOwner: number) => boolean {
    return (idx: number, prevOwner: number): boolean => {
      const tOwner = territory.trailGrid[idx];
      if (tOwner !== 0 && tOwner !== spawnerId) {
        return false;
      }
      if (prevOwner <= 0 || prevOwner === spawnerId) {
        return true;
      }
      const owner = entityById.get(prevOwner);
      if (!owner || !owner.alive) {
        return true;
      }
      if (owner.invulnerableTimer > 0) {
        return false;
      }
      if (idx === getHeadCellIndex(owner)) {
        return false;
      }
      if (owner.isHuman) {
        if (territory.getOwnedCount(owner.id) <= 1) {
          return false;
        }
        if (owner.trailCells.length > 0) {
          const anchor = owner.trailCells[0];
          const ax = anchor % width;
          const ay = (anchor - ax) / width;
          const ix = idx % width;
          const iy = (idx - ix) / width;
          if (Math.abs(ix - ax) <= 1 && Math.abs(iy - ay) <= 1) {
            let anchorNeighbors = 0;
            for (let dy = -1; dy <= 1; dy++) {
              const ny = ay + dy;
              if (ny < 0 || ny >= height) continue;
              const row = ny * width;
              for (let dx = -1; dx <= 1; dx++) {
                const nx = ax + dx;
                if (nx < 0 || nx >= width) continue;
                if (territory.grid[row + nx] === owner.id) {
                  anchorNeighbors++;
                  if (anchorNeighbors >= 2) break;
                }
              }
              if (anchorNeighbors >= 2) break;
            }
            if (anchorNeighbors <= 1) {
              return false;
            }
          }
        }
      }
      return true;
    };
  }

  function respawnHuman2P(
    victim: Entity,
    bankedDelta: number,
    events: GameEvent[],
    reason: EliminationReason,
  ): void {
    const spawn = findSafe2PHumanRespawnCell(victim.id);
    const angle = computeSafeInitialAngle(spawn.x, spawn.y);

    victim.startingBaseCells = territory.stampBase(
      victim.id,
      spawn.x,
      spawn.y,
      STARTING_BASE_RADIUS_CELLS,
      { canOverwrite: buildRespawnOverwriteGuard(victim.id) },
    );
    victim.alive = true;
    victim.x = (spawn.x + 0.5) * cellSize;
    victim.y = (spawn.y + 0.5) * cellSize;
    victim.angle = angle;
    victim.targetAngle = angle;
    victim.inTerritory = true;
    victim.trailCells.length = 0;
    victim.invulnerableTimer = RESPAWN_INVULN_SEC;

    // Prevent Phase C in the same tick from tracing stale pre-death cells
    const entityIdx = entities.indexOf(victim);
    if (entityIdx !== -1) {
      movedMask[entityIdx] = 0;
      prevCellsX[entityIdx] = spawn.x;
      prevCellsY[entityIdx] = spawn.y;
      currCellsX[entityIdx] = spawn.x;
      currCellsY[entityIdx] = spawn.y;
    }

    syncOwnershipStats();

    events.push({
      type: 'PLAYER_RESPAWN',
      entityId: victim.id,
      playerSlot: victim.playerSlot!,
      x: victim.x,
      y: victim.y,
      bankedDelta,
      newBankedPercent: victim.bankedPercent,
      attempts: victim.attempts,
      reason,
    });
  }

  function awardPinConquests(human: Entity, events: GameEvent[]): void {
    if (!human.isHuman || !human.alive || phase !== 'PLAYING') return;

    // Permanently award any arena pin whose grid cell is now owned by this human
    // (Pre-conquered pins in 1P are already inside human.conqueredPinIds and NEVER re-fire PIN_CONQUERED)
    for (let i = 0; i < arenaMask.pins.length; i++) {
      const pin = arenaMask.pins[i];
      if (human.conqueredPinIds.includes(pin.id)) continue;
      const pinIdx = pin.gridY * width + pin.gridX;
      if (territory.grid[pinIdx] === human.id) {
        human.conqueredPinIds.push(pin.id);
        human.attemptNewPinIds.push(pin.id);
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
  }

  /**
   * Order-independent end-of-tick victory evaluation.
   * Evaluates ALL humans after all captures/pin awards on this tick so array order
   * (P1 vs P2) never grants unfair priority on simultaneous same-tick completion.
   */
  function evaluateEndOfTickVictory(events: GameEvent[]): void {
    if (phase !== 'PLAYING') return;
    const totalPins = arenaMask.pins.length;

    if (mode === '1p') {
      const p1 = entities.find((e) => e.isHuman && e.playerSlot === 1);
      if (!p1 || !p1.alive) return;

      // Always award pins BEFORE updating cumulativeCreditSecured / conquestReadyInAttempt / victory
      awardPinConquests(p1, events);
      syncOwnershipStats();

      const allPinsConquered = totalPins === 0 || p1.conqueredPinIds.length >= totalPins;
      conquestReadyInAttempt = !wasAlreadyConquered && cumulativeCreditSecured && allPinsConquered;

      // 1P NEVER interrupts an active run unless single-attempt progress itself hits >= 99.95% AND all pins!
      if (p1.attemptPercent >= VICTORY_PERCENT_EPSILON && allPinsConquered) {
        phase = 'VICTORY';
        victoryType = 'single_attempt_full';
        pendingWinnerId = p1.id;
        pendingWinnerSlot = 1;
        pendingIsDraw = false;
        victoryStars = computeAttemptStars(priorAttempts + 1);
        events.push({
          type: 'VICTORY',
          stars: victoryStars,
          percent: 100,
          conqueredPinIds: [...p1.conqueredPinIds],
          victoryType: 'single_attempt_full',
          attemptPeakPercent,
        });
      }
      return;
    }

    // 2P: evaluate ALL living humans simultaneously (totalProgress >= 99.95% AND all arena pins)
    const qualifyingWinners: Entity[] = [];
    for (let i = 0; i < entities.length; i++) {
      const h = entities[i];
      if (!h.isHuman || !h.alive) continue;
      awardPinConquests(h, events);
      const allPinsConquered = totalPins === 0 || h.conqueredPinIds.length >= totalPins;
      const totalProgress = Math.min(100, h.bankedPercent + h.attemptPercent);
      if (totalProgress >= VICTORY_PERCENT_EPSILON && allPinsConquered) {
        qualifyingWinners.push(h);
      }
    }

    if (qualifyingWinners.length === 1) {
      phase = 'ROUND_OVER_DELAY';
      phaseDelayRemaining = ROUND_OVER_DELAY_SEC;
      pendingTerminalPhase = 'ROUND_OVER';
      pendingWinnerId = qualifyingWinners[0].id;
      pendingWinnerSlot = qualifyingWinners[0].playerSlot;
      pendingIsDraw = false;
    } else if (qualifyingWinners.length >= 2) {
      phase = 'ROUND_OVER_DELAY';
      phaseDelayRemaining = ROUND_OVER_DELAY_SEC;
      pendingTerminalPhase = 'ROUND_OVER';
      pendingWinnerId = null;
      pendingWinnerSlot = null;
      pendingIsDraw = true;
    }
  }

  function resolveKillerTrailAfterInheritance(
    killer: Entity,
    events: GameEvent[],
    newChecks: Array<{ epoch: number; attackerId: number }>,
  ): void {
    if (!killer.alive || killer.trailCells.length === 0) return;

    // Remove stale trailGrid markers for any cells now owned by killer
    for (let i = 0; i < killer.trailCells.length; i++) {
      const idx = killer.trailCells[i];
      if (territory.grid[idx] === killer.id && territory.trailGrid[idx] === killer.id) {
        territory.trailGrid[idx] = 0;
      }
    }

    const headIdx = getHeadCellIndex(killer);
    if (territory.grid[headIdx] === killer.id) {
      // Killer's head is now inside their expanded territory: close loop & run standard capture
      activeIdScratch.length = 0;
      for (let k = 0; k < entities.length; k++) {
        if (entities[k].alive) activeIdScratch.push(entities[k].id);
      }

      const prevPercent = killer.percent;
      const capEpoch = territory.nextOverwriteEpoch();
      const captureRes = territory.captureTerritory(
        killer.id,
        killer.trailCells,
        activeIdScratch,
        {
          canOverwrite: buildCaptureCanOverwrite(killer.id),
          overwriteEpoch: capEpoch,
        },
      );
      territory.clearTrailByEntityScan(killer.id, killer.trailCells);
      killer.inTerritory = true;
      syncOwnershipStats();

      if (captureRes.cellsGained > 0) {
        events.push({
          type: 'CAPTURE',
          entityId: killer.id,
          cellsGained: captureRes.cellsGained,
          percentGained: Number(Math.max(0, killer.percent - prevPercent).toFixed(2)),
          x: killer.x,
          y: killer.y,
        });
      }

      newChecks.push({ epoch: capEpoch, attackerId: killer.id });
    } else {
      // Case 2: Killer's head is still outside own territory.
      // Any owned cell at or before lastOwnedPos connects back into killer's territory cleanly.
      let lastOwnedPos = -1;
      for (let i = 0; i < killer.trailCells.length; i++) {
        if (territory.grid[killer.trailCells[i]] === killer.id) {
          lastOwnedPos = i;
        }
      }

      if (lastOwnedPos !== -1) {
        const prefix = killer.trailCells.slice(0, lastOwnedPos + 1);
        const remainder = killer.trailCells.slice(lastOwnedPos + 1);
        const needsFloodCapture = prefix.some((c) => territory.grid[c] !== killer.id);

        if (needsFloodCapture) {
          activeIdScratch.length = 0;
          for (let k = 0; k < entities.length; k++) {
            if (entities[k].alive) activeIdScratch.push(entities[k].id);
          }
          const prevPercent = killer.percent;
          const capEpoch = territory.nextOverwriteEpoch();
          const captureRes = territory.captureTerritory(
            killer.id,
            prefix,
            activeIdScratch,
            {
              canOverwrite: buildCaptureCanOverwrite(killer.id),
              overwriteEpoch: capEpoch,
            },
          );
          syncOwnershipStats();
          if (captureRes.cellsGained > 0) {
            events.push({
              type: 'CAPTURE',
              entityId: killer.id,
              cellsGained: captureRes.cellsGained,
              percentGained: Number(Math.max(0, killer.percent - prevPercent).toFixed(2)),
              x: killer.x,
              y: killer.y,
            });
          }
          newChecks.push({ epoch: capEpoch, attackerId: killer.id });
        }

        killer.trailCells.length = 0;
        for (let i = 0; i < remainder.length; i++) {
          const rIdx = remainder[i];
          if (territory.grid[rIdx] !== killer.id) {
            killer.trailCells.push(rIdx);
          } else if (territory.trailGrid[rIdx] === killer.id) {
            territory.trailGrid[rIdx] = 0;
          }
        }
        if (killer.trailCells.length === 0 && territory.grid[headIdx] === killer.id) {
          killer.inTerritory = true;
        }
      }
    }

    if (killer.isHuman) {
      awardPinConquests(killer, events);
    }
  }

  function resolveDisconnections(
    initialChecks: Array<{ epoch: number; attackerId: number }>,
    events: GameEvent[],
    extraCapturedRivalIds?: ReadonlySet<number>,
  ): void {
    const maxIterations = Math.max(1, entities.length);
    let currentChecks = initialChecks;
    let currentExtraCaptured = extraCapturedRivalIds;

    const resolveAttackerForVictim = (
      victim: Entity,
      headIdx: number,
    ): Entity | null => {
      const cellOwner = territory.grid[headIdx];
      if (cellOwner !== NEUTRAL_CELL && cellOwner !== WALL_CELL && cellOwner !== victim.id) {
        const direct = entityById.get(cellOwner);
        if (direct && direct.alive) return direct;
      }
      for (let c = 0; c < currentChecks.length; c++) {
        const cand = entityById.get(currentChecks[c].attackerId);
        if (cand && cand.alive && cand.id !== victim.id) {
          return cand;
        }
      }
      return null;
    };

    for (let iter = 0; iter < maxIterations; iter++) {
      if (phase !== 'PLAYING') break;

      const victimsToEliminate: Array<{
        victim: Entity;
        killer: Entity | null;
        reason: EliminationReason;
      }> = [];

      for (let i = 0; i < entities.length; i++) {
        const e = entities[i];
        if (!e.alive || e.invulnerableTimer > 0) continue;

        const headIdx = getHeadCellIndex(e);

        // Case A: Zero territory
        if (territory.getOwnedCount(e.id) <= 0) {
          victimsToEliminate.push({
            victim: e,
            killer: resolveAttackerForVictim(e, headIdx),
            reason: 'territory_disconnected',
          });
          continue;
        }

        // Case B: Stranded off own territory (swallowed island underfoot)
        if (e.trailCells.length === 0) {
          if (
            territory.grid[headIdx] !== e.id &&
            currentChecks.some((chk) => territory.wasOverwrittenInEpoch(headIdx, chk.epoch))
          ) {
            victimsToEliminate.push({
              victim: e,
              killer: resolveAttackerForVictim(e, headIdx),
              reason: 'territory_disconnected',
            });
          }
          continue;
        }

        // Case D: Mid-trail swallowed by capture or inheritance overwrite
        let midTrailSwallowed = false;
        let midTrailAttacker: Entity | null = null;

        if (currentExtraCaptured?.has(e.id)) {
          midTrailSwallowed = true;
          midTrailAttacker = resolveAttackerForVictim(e, headIdx);
        } else {
          for (let t = 0; t < e.trailCells.length && !midTrailSwallowed; t++) {
            const tIdx = e.trailCells[t];
            for (let c = 0; c < currentChecks.length; c++) {
              const chk = currentChecks[c];
              if (
                chk.attackerId !== e.id &&
                territory.wasOverwrittenInEpoch(tIdx, chk.epoch)
              ) {
                midTrailSwallowed = true;
                const cand = entityById.get(chk.attackerId);
                midTrailAttacker = cand && cand.alive ? cand : null;
                break;
              }
            }
          }
        }

        if (midTrailSwallowed) {
          victimsToEliminate.push({
            victim: e,
            killer: midTrailAttacker,
            reason: 'territory_disconnected',
          });
          continue;
        }

        // Case C: Severed trail anchor (8-way adjacency around trail[0])
        const anchorIdx = e.trailCells[0];
        if (!territory.has8WayAdjacentOwner(anchorIdx, e.id)) {
          victimsToEliminate.push({
            victim: e,
            killer: resolveAttackerForVictim(e, headIdx),
            reason: 'territory_disconnected',
          });
        }
      }

      if (victimsToEliminate.length === 0) break;

      currentExtraCaptured = undefined;
      currentChecks = eliminateEntitiesBatch(victimsToEliminate, events, false);
    }
  }

  function eliminateEntitiesBatch(
    batch: ReadonlyArray<{
      victim: Entity;
      killer: Entity | null;
      reason: EliminationReason;
    }>,
    events: GameEvent[],
    cascadeDisconnections = true,
  ): Array<{ epoch: number; attackerId: number }> {
    const activeBatch = batch.filter((item) => item.victim.alive);
    if (activeBatch.length === 0) return [];

    // 1. CRITICAL: Snapshot live ownership & attemptPercent for ALL victims BEFORE any transfer/clear!
    const snapshots = activeBatch.map(({ victim, killer, reason }) => {
      const liveOwned =
        reason === 'zero_territory' ? 0 : territory.getOwnedCount(victim.id);
      const livePercent = Number(
        ((liveOwned / Math.max(1, territory.totalPlayableCells)) * 100).toFixed(2),
      );
      const liveAttemptPct =
        reason === 'zero_territory' || liveOwned === 0
          ? 0
          : computeAttemptPercent(
              liveOwned,
              victim.startingBaseCells,
              territory.totalPlayableCells,
            );
      preDeathPercent.set(victim.id, livePercent);
      preDeathOwned.set(victim.id, liveOwned);
      if (victim.isHuman && mode === '1p') {
        preDeathAttemptPercent = liveAttemptPct;
        lastEliminationReason = reason;
      }
      return {
        victim,
        killer,
        reason,
        liveAttemptPct,
        deathX: victim.x,
        deathY: victim.y,
      };
    });

    // 2. Mark ALL batch victims dead first, credit killers, clear victim trails ONLY, emit ELIMINATION
    for (let i = 0; i < snapshots.length; i++) {
      const { victim, killer, reason, deathX, deathY } = snapshots[i];
      if (killer && killer.id !== victim.id) {
        killer.eliminations++;
      }
      victim.alive = false;
      territory.clearTrailByEntityScan(victim.id, victim.trailCells);
      events.push({
        type: 'ELIMINATION',
        victimId: victim.id,
        killerId: killer && killer.id !== victim.id ? killer.id : null,
        reason,
        x: deathX,
        y: deathY,
      });
    }

    // 3. Killer Territory Inheritance vs Neutral Clear BEFORE any respawns!
    const inheritedKillerIds: number[] = [];
    const newChecks: Array<{ epoch: number; attackerId: number }> = [];

    for (let i = 0; i < snapshots.length; i++) {
      const { victim, killer } = snapshots[i];
      const canInherit =
        killer !== null &&
        killer.id !== victim.id &&
        killer.alive === true;
      if (canInherit) {
        const transferEpoch = territory.nextOverwriteEpoch();
        const transferred = territory.transferTerritory(
          victim.id,
          killer.id,
          transferEpoch,
        );
        if (transferred > 0) {
          if (!inheritedKillerIds.includes(killer.id)) {
            inheritedKillerIds.push(killer.id);
          }
          newChecks.push({ epoch: transferEpoch, attackerId: killer.id });
        }
      } else {
        territory.clearEntity(victim.id, victim.trailCells);
      }
    }

    // 4. Deterministically resolve surviving killers' active trails & award inherited pins
    syncOwnershipStats();
    for (let i = 0; i < inheritedKillerIds.length; i++) {
      const killer = entityById.get(inheritedKillerIds[i]);
      if (!killer || !killer.alive) continue;
      if (killer.trailCells.length > 0) {
        resolveKillerTrailAfterInheritance(killer, events, newChecks);
      } else if (killer.isHuman) {
        awardPinConquests(killer, events);
      }
    }
    syncOwnershipStats();

    // 5. Post-elimination behavior:
    //    - 2P human: bank pre-transfer attemptPercent into match-scoped bankedPercent & respawn immediately!
    //    - 1P human: end attempt via ROUND_OVER_DELAY -> GAME_OVER
    //    - Bot: schedule bot respawn timer
    for (let i = 0; i < snapshots.length; i++) {
      const { victim, reason, liveAttemptPct } = snapshots[i];
      if (victim.isHuman) {
        if (mode === '2p') {
          victim.bankedPercent = Math.min(100, victim.bankedPercent + liveAttemptPct);
          victim.attempts += 1;
          respawnHuman2P(victim, liveAttemptPct, events, reason);
        } else if (phase === 'PLAYING') {
          if (liveAttemptPct > attemptPeakPercent) {
            attemptPeakPercent = liveAttemptPct;
          }
          const finalBanked = cumulativeCreditSecured
            ? 100
            : Math.min(100, initialBankedPercent + liveAttemptPct);
          if (finalBanked >= VICTORY_PERCENT_EPSILON) {
            cumulativeCreditSecured = true;
          }
          const totalPins = arenaMask.pins.length;
          const allPinsConquered =
            totalPins === 0 || victim.conqueredPinIds.length >= totalPins;

          if (!wasAlreadyConquered && finalBanked >= VICTORY_PERCENT_EPSILON && allPinsConquered) {
            // Deferred Cumulative Victory: player secured 100% credit + all pins!
            conquestReadyInAttempt = true;
            victoryType = 'deferred_cumulative';
            pendingWinnerId = victim.id;
            pendingWinnerSlot = 1;
            pendingIsDraw = false;
            victoryStars = computeAttemptStars(priorAttempts + 1);
            phase = 'ROUND_OVER_DELAY';
            phaseDelayRemaining = ROUND_OVER_DELAY_SEC;
            pendingTerminalPhase = 'VICTORY';
          } else {
            // Standard attempt end (either not yet conquered, or replaying an already-conquered map)
            phase = 'ROUND_OVER_DELAY';
            phaseDelayRemaining = ROUND_OVER_DELAY_SEC;
            pendingTerminalPhase = 'GAME_OVER';
            pendingWinnerId = null;
            pendingWinnerSlot = null;
            pendingIsDraw = false;
          }
        }
      } else if (victim.botState) {
        victim.botState.respawnTimer = BOT_RESPAWN_DELAY_SEC;
      }
    }

    // 6. Bounded cascade check for any third-party disconnection triggered by inheritance
    if (cascadeDisconnections && newChecks.length > 0 && phase === 'PLAYING') {
      resolveDisconnections(newChecks, events);
    }

    return newChecks;
  }

  function eliminateEntity(
    victim: Entity,
    killer: Entity | null,
    reason: EliminationReason,
    events: GameEvent[],
  ): void {
    eliminateEntitiesBatch([{ victim, killer, reason }], events, true);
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
    bot.startingBaseCells = territory.stampBase(
      bot.id,
      spawn.x,
      spawn.y,
      STARTING_BASE_RADIUS_CELLS,
      { canOverwrite: buildRespawnOverwriteGuard(bot.id) },
    );
    if (bot.startingBaseCells === 0) {
      bot.botState.respawnTimer = BOT_RESPAWN_RETRY_DELAY_SEC;
      return;
    }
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
            isDraw: pendingIsDraw,
            scores: build2PScores(),
          });
        } else if (pendingTerminalPhase === 'VICTORY') {
          const p1 = entities.find((e) => e.isHuman && e.playerSlot === 1);
          phase = 'VICTORY';
          const resolvedStars = victoryStars ?? computeAttemptStars(priorAttempts + 1);
          victoryStars = resolvedStars;
          events.push({
            type: 'VICTORY',
            stars: resolvedStars,
            percent: 100,
            conqueredPinIds: p1 ? [...p1.conqueredPinIds] : [],
            victoryType: victoryType ?? 'deferred_cumulative',
            attemptPeakPercent,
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
            // Equal territory: simultaneous batch mutual elimination (snapshots BOTH before clearing)
            eliminateEntitiesBatch(
              [
                { victim: a, killer: b, reason: 'head_on' },
                { victim: b, killer: a, reason: 'head_on' },
              ],
              events,
            );
          }

          if (!a.alive || a.invulnerableTimer > 0) {
            break;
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
            if (!e.alive || phase !== 'PLAYING') break;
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
            const captureEpoch = territory.nextOverwriteEpoch();
            const captureRes = territory.captureTerritory(
              e.id,
              e.trailCells,
              activeIdScratch,
              {
                canOverwrite: buildCaptureCanOverwrite(e.id),
                overwriteEpoch: captureEpoch,
              },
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

            if (e.isHuman) {
              awardPinConquests(e, events);
            }

            const extraCapturedSet =
              captureRes.capturedRivalTrailIds.length > 0
                ? new Set(captureRes.capturedRivalTrailIds)
                : undefined;
            resolveDisconnections(
              [{ epoch: captureEpoch, attackerId: e.id }],
              events,
              extraCapturedSet,
            );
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

    // 5. Phase D: Order-independent end-of-tick victory check (evaluates all humans simultaneously)
    evaluateEndOfTickVictory(events);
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

    getPreDeathAttemptPercent(): number | null {
      return preDeathAttemptPercent;
    },

    getSnapshot(): EngineSnapshot {
      const p1 = mode === '1p' ? entities.find((e) => e.isHuman && e.playerSlot === 1) : undefined;
      const finalBankedPercent =
        mode === '1p'
          ? cumulativeCreditSecured
            ? 100
            : Math.min(100, initialBankedPercent + (preDeathAttemptPercent ?? p1?.attemptPercent ?? 0))
          : 0;

      return {
        phase,
        tick,
        elapsedSec,
        phaseDelayRemaining,
        winnerId: pendingWinnerId,
        winnerSlot: pendingWinnerSlot,
        isDraw: pendingIsDraw,
        victoryStars,
        botRespawnsPaused,
        initialBankedPercent,
        priorAttempts,
        preDeathAttemptPercent,
        lastEliminationReason,
        preConqueredPinIds,
        wasAlreadyConquered,
        attemptPeakPercent,
        cumulativeCreditSecured,
        conquestReadyInAttempt,
        victoryType,
        finalBankedPercent,
        entities,
        grid: territory.grid,
        trailGrid: territory.trailGrid,
        dirty: territory.dirty,
      };
    },
  };
}
