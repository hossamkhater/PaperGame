import { WALL_CELL } from '../map/arenaMask';
import { BOT_TUNING, SELF_TRAIL_GRACE_CELLS } from './constants';
import type { TerritoryGrid } from './territoryGrid';
import type { BotRuntimeState, Difficulty, Entity } from './types';

export type RngFn = () => number;

export function normalizeAngle(angle: number): number {
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function angleDiff(from: number, to: number): number {
  return normalizeAngle(to - from);
}

export function createInitialBotState(
  rng: RngFn,
  difficulty: Difficulty,
  homeCellX: number,
  homeCellY: number,
  initialAngle: number,
): BotRuntimeState {
  const tuning = BOT_TUNING[difficulty];
  const loopBudgetCells =
    tuning.minLoopCells +
    Math.floor(rng() * (tuning.maxLoopCells - tuning.minLoopCells + 1));

  return {
    state: 'EXPAND',
    decisionTimer: tuning.reactionDelaySec * rng(),
    desiredAngle: initialAngle,
    loopBudgetCells,
    loopTurnDir: rng() < 0.5 ? 1 : -1,
    expandTimer: 0,
    respawnTimer: 0,
    homeCellX,
    homeCellY,
  };
}

function isOlderSelfTrail(entity: Entity, idx: number): boolean {
  const trail = entity.trailCells;
  const checkEnd = trail.length - SELF_TRAIL_GRACE_CELLS;
  if (checkEnd <= 0) return false;
  for (let i = 0; i < checkEnd; i++) {
    if (trail[i] === idx) return true;
  }
  return false;
}

function findNearestOwnedCell(
  entity: Entity,
  cx: number,
  cy: number,
  territory: TerritoryGrid,
): { x: number; y: number } {
  const w = territory.width;
  const h = territory.height;
  const grid = territory.grid;
  const id = entity.id;

  // Expanding square ring search around (cx, cy)
  const maxRing = 48;
  for (let r = 1; r <= maxRing; r++) {
    let bestX = -1;
    let bestY = -1;
    let bestD2 = Infinity;

    const minX = Math.max(0, cx - r);
    const maxX = Math.min(w - 1, cx + r);
    const minY = Math.max(0, cy - r);
    const maxY = Math.min(h - 1, cy + r);

    // Top & bottom edges
    for (let x = minX; x <= maxX; x++) {
      if (grid[minY * w + x] === id) {
        const d2 = (x - cx) * (x - cx) + (minY - cy) * (minY - cy);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestX = x;
          bestY = minY;
        }
      }
      if (grid[maxY * w + x] === id) {
        const d2 = (x - cx) * (x - cx) + (maxY - cy) * (maxY - cy);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestX = x;
          bestY = maxY;
        }
      }
    }

    // Left & right edges
    for (let y = minY + 1; y < maxY; y++) {
      if (grid[y * w + minX] === id) {
        const d2 = (minX - cx) * (minX - cx) + (y - cy) * (y - cy);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestX = minX;
          bestY = y;
        }
      }
      if (grid[y * w + maxX] === id) {
        const d2 = (maxX - cx) * (maxX - cx) + (y - cy) * (y - cy);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestX = maxX;
          bestY = y;
        }
      }
    }

    if (bestX !== -1) {
      return { x: bestX, y: bestY };
    }
  }

  // Fallback to cached home anchor
  if (entity.botState) {
    return { x: entity.botState.homeCellX, y: entity.botState.homeCellY };
  }
  return { x: cx, y: cy };
}

function scoreDirection(
  entity: Entity,
  angle: number,
  territory: TerritoryGrid,
  cellSize: number,
): number {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const w = territory.width;
  const h = territory.height;
  const grid = territory.grid;
  const wallDist = territory.wallDist;

  let score = 0;
  const probes = [1.0, 2.0, 3.2, 4.5];

  for (let i = 0; i < probes.length; i++) {
    const dist = probes[i] * cellSize;
    const px = Math.floor((entity.x + cos * dist) / cellSize);
    const py = Math.floor((entity.y + sin * dist) / cellSize);

    if (px < 0 || px >= w || py < 0 || py >= h) {
      return -1000 + i * 50;
    }

    const idx = py * w + px;
    if (grid[idx] === WALL_CELL) {
      return -1000 + i * 50;
    }

    if (isOlderSelfTrail(entity, idx)) {
      score -= 18 / (i + 1);
    }

    const wd = wallDist[idx];
    if (wd <= 1) {
      score -= 80 / (i + 1);
    } else if (wd === 2) {
      score -= 24 / (i + 1);
    } else {
      score += Math.min(wd, 12) * (1.2 / (i + 1));
    }
  }

  return score;
}

function pickSafestAngleToward(
  entity: Entity,
  preferredAngle: number,
  territory: TerritoryGrid,
  cellSize: number,
): number {
  // Sample candidate offsets around preferredAngle; pick best combining safety & alignment
  const offsets = [0, 0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.55, -1.55, 2.1, -2.1, Math.PI];
  let bestAngle = preferredAngle;
  let bestTotal = -Infinity;

  for (let i = 0; i < offsets.length; i++) {
    const cand = normalizeAngle(preferredAngle + offsets[i]);
    const safety = scoreDirection(entity, cand, territory, cellSize);
    const alignmentPenalty = Math.abs(offsets[i]) * 8;
    const total = safety - alignmentPenalty;
    if (total > bestTotal) {
      bestTotal = total;
      bestAngle = cand;
    }
  }

  return bestAngle;
}

function computeWallDistGradientAngle(
  cx: number,
  cy: number,
  territory: TerritoryGrid,
): number | null {
  const w = territory.width;
  const h = territory.height;
  const wallDist = territory.wallDist;
  const centerIdx = cy * w + cx;
  const centerWd = wallDist[centerIdx] ?? 0;

  let gx = 0;
  let gy = 0;

  for (let dy = -2; dy <= 2; dy++) {
    const ny = cy + dy;
    if (ny < 0 || ny >= h) continue;
    for (let dx = -2; dx <= 2; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = cx + dx;
      if (nx < 0 || nx >= w) continue;
      const wd = wallDist[ny * w + nx];
      const delta = wd - centerWd;
      const invLen = 1 / Math.hypot(dx, dy);
      gx += dx * invLen * delta;
      gy += dy * invLen * delta;
    }
  }

  if (Math.hypot(gx, gy) < 1e-4) {
    return null;
  }
  return Math.atan2(gy, gx);
}

function findOpportunisticCutAngle(
  entity: Entity,
  entities: readonly Entity[],
  territory: TerritoryGrid,
  cellSize: number,
  maxRadiusCells: number,
): number | null {
  const cx = Math.floor(entity.x / cellSize);
  const cy = Math.floor(entity.y / cellSize);
  const w = territory.width;
  const maxR2 = maxRadiusCells * maxRadiusCells;

  let bestD2 = maxR2 + 1;
  let targetX = -1;
  let targetY = -1;

  for (let i = 0; i < entities.length; i++) {
    const rival = entities[i];
    if (
      rival.id === entity.id ||
      !rival.alive ||
      rival.invulnerableTimer > 0 ||
      rival.trailCells.length === 0
    ) {
      continue;
    }

    const trail = rival.trailCells;
    // Sample every 2nd cell (plus last cell) for O(1)-ish speed
    for (let t = 0; t < trail.length; t += 2) {
      const idx = trail[t];
      const tx = idx % w;
      const ty = (idx - tx) / w;
      if (territory.wallDist[idx] < 2) continue;
      const dx = tx - cx;
      const dy = ty - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2 && d2 >= 2) {
        bestD2 = d2;
        targetX = tx;
        targetY = ty;
      }
    }
  }

  if (targetX === -1) return null;
  return Math.atan2(
    (targetY + 0.5) * cellSize - entity.y,
    (targetX + 0.5) * cellSize - entity.x,
  );
}

function isThreatenedByRival(
  entity: Entity,
  entities: readonly Entity[],
  territory: TerritoryGrid,
  cellSize: number,
): boolean {
  if (entity.trailCells.length < 4) return false;
  const w = territory.width;
  const dangerDist2 = 8 * 8;

  for (let i = 0; i < entities.length; i++) {
    const rival = entities[i];
    if (rival.id === entity.id || !rival.alive) continue;
    const rx = Math.floor(rival.x / cellSize);
    const ry = Math.floor(rival.y / cellSize);

    for (let t = 0; t < entity.trailCells.length; t += 3) {
      const idx = entity.trailCells[t];
      const tx = idx % w;
      const ty = (idx - tx) / w;
      const dx = rx - tx;
      const dy = ry - ty;
      if (dx * dx + dy * dy <= dangerDist2) {
        return true;
      }
    }
  }
  return false;
}

export function updateBotAI(
  entity: Entity,
  entities: readonly Entity[],
  territory: TerritoryGrid,
  cellSize: number,
  difficulty: Difficulty,
  dt: number,
  rng: RngFn,
): void {
  const bot = entity.botState;
  if (!bot || !entity.alive) return;

  const tuning = BOT_TUNING[difficulty];
  const w = territory.width;
  const h = territory.height;
  const cx = Math.max(0, Math.min(w - 1, Math.floor(entity.x / cellSize)));
  const cy = Math.max(0, Math.min(h - 1, Math.floor(entity.y / cellSize)));
  const curIdx = cy * w + cx;

  if (entity.inTerritory) {
    bot.homeCellX = cx;
    bot.homeCellY = cy;
  }

  const curWallDist = territory.wallDist[curIdx] ?? 0;

  // Lookahead check for imminent wall or older self-trail collision
  const lookDist = 2.4 * cellSize;
  const lx = Math.floor((entity.x + Math.cos(entity.angle) * lookDist) / cellSize);
  const ly = Math.floor((entity.y + Math.sin(entity.angle) * lookDist) / cellSize);
  const lookOob = lx < 0 || lx >= w || ly < 0 || ly >= h;
  const lookIdx = lookOob ? -1 : ly * w + lx;
  const lookWallHazard =
    lookOob ||
    territory.grid[lookIdx] === WALL_CELL ||
    territory.wallDist[lookIdx] <= 1;

  // Immediate Priority 1: Border-smart AVOID_WALL when wallDist <= 3 or approaching wall
  if (curWallDist <= 3 || lookWallHazard) {
    bot.state = 'AVOID_WALL';
    const gradAngle = computeWallDistGradientAngle(cx, cy, territory);
    const preferred = gradAngle ?? normalizeAngle(entity.angle + Math.PI * 0.75 * bot.loopTurnDir);
    const safeAngle = pickSafestAngleToward(entity, preferred, territory, cellSize);
    bot.desiredAngle = safeAngle;
    entity.targetAngle = safeAngle;
    return;
  }

  // Reaction-delay gated tactical FSM
  bot.decisionTimer -= dt;
  if (bot.decisionTimer > 0) {
    entity.targetAngle = bot.desiredAngle;
    return;
  }

  bot.decisionTimer = tuning.reactionDelaySec * (0.8 + 0.4 * rng());

  if (entity.inTerritory) {
    // Inside own territory: plan a fresh expansion loop toward deeper neutral/rival land
    bot.state = 'EXPAND';
    bot.expandTimer = 0;
    bot.loopTurnDir = rng() < 0.5 ? 1 : -1;
    bot.loopBudgetCells =
      tuning.minLoopCells +
      Math.floor(rng() * (tuning.maxLoopCells - tuning.minLoopCells + 1));

    // Prefer heading away from walls & slightly varied
    const baseAngle = normalizeAngle(entity.angle + (rng() - 0.5) * 1.4);
    bot.desiredAngle = pickSafestAngleToward(entity, baseAngle, territory, cellSize);
    entity.targetAngle = bot.desiredAngle;
    return;
  }

  // Outside territory with active trail
  bot.expandTimer += tuning.reactionDelaySec;
  const trailLen = entity.trailCells.length;
  const threatened =
    difficulty !== 'easy' && isThreatenedByRival(entity, entities, territory, cellSize);

  const shouldReturnHome =
    trailLen >= bot.loopBudgetCells ||
    threatened ||
    (bot.state === 'RETURN_HOME' && trailLen > 0);

  if (shouldReturnHome) {
    bot.state = 'RETURN_HOME';
    const home = findNearestOwnedCell(entity, cx, cy, territory);
    bot.homeCellX = home.x;
    bot.homeCellY = home.y;
    const toHome = Math.atan2(
      (home.y + 0.5) * cellSize - entity.y,
      (home.x + 0.5) * cellSize - entity.x,
    );
    bot.desiredAngle = pickSafestAngleToward(entity, toHome, territory, cellSize);
    entity.targetAngle = bot.desiredAngle;
    return;
  }

  // Check for opportunistic rival trail cut
  if (trailLen < bot.loopBudgetCells * 0.72 && rng() < tuning.aggression) {
    const cutAngle = findOpportunisticCutAngle(
      entity,
      entities,
      territory,
      cellSize,
      tuning.cutScanRadiusCells,
    );
    if (cutAngle !== null) {
      bot.state = 'OPPORTUNISTIC_CUT';
      bot.desiredAngle = pickSafestAngleToward(entity, cutAngle, territory, cellSize);
      entity.targetAngle = bot.desiredAngle;
      return;
    }
  }

  // Continue expanding in a clean Paper.io arc that curves back toward home
  bot.state = 'EXPAND';
  const curvedAngle = normalizeAngle(
    entity.angle + bot.loopTurnDir * tuning.curveRateRadPerSec * Math.max(0.2, tuning.reactionDelaySec),
  );
  bot.desiredAngle = pickSafestAngleToward(entity, curvedAngle, territory, cellSize);
  entity.targetAngle = bot.desiredAngle;
}
