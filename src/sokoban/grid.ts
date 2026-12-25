import type { DirKey, GridPos, SokobanGoalDef, SokobanHintResult, SokobanLevelDef } from './types';

export const DIR_DELTA: Record<DirKey, GridPos> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 }
};

export const ALL_DIRS: readonly DirKey[] = ['up', 'down', 'left', 'right'];

export function posKey(x: number, y: number): string {
  return `${x},${y}`;
}

export function deltaToDir(dx: number, dy: number): DirKey | null {
  if (dx === 0 && dy === -1) return 'up';
  if (dx === 0 && dy === 1) return 'down';
  if (dx === -1 && dy === 0) return 'left';
  if (dx === 1 && dy === 0) return 'right';
  return null;
}

export interface CratePosState {
  id: string;
  x: number;
  y: number;
  color: string;
}

export function buildFloorSet(level: SokobanLevelDef): Set<string> {
  return new Set(level.floors.map((p) => posKey(p.x, p.y)));
}

export function buildGoalMap(goals: readonly SokobanGoalDef[]): Map<string, SokobanGoalDef> {
  const m = new Map<string, SokobanGoalDef>();
  for (const g of goals) m.set(posKey(g.x, g.y), g);
  return m;
}

export function isCrateOnValidGoal(
  crate: CratePosState,
  goalMap: ReadonlyMap<string, SokobanGoalDef>,
  colorMatched: boolean
): boolean {
  const goal = goalMap.get(posKey(crate.x, crate.y));
  if (!goal) return false;
  if (!colorMatched) return true;
  return goal.color === crate.color;
}

export function countSeatedCrates(
  crates: readonly CratePosState[],
  goalMap: ReadonlyMap<string, SokobanGoalDef>,
  colorMatched: boolean
): number {
  let count = 0;
  for (const c of crates) {
    if (isCrateOnValidGoal(c, goalMap, colorMatched)) count += 1;
  }
  return count;
}

export function isSokobanSolved(
  crates: readonly CratePosState[],
  goalMap: ReadonlyMap<string, SokobanGoalDef>,
  colorMatched: boolean
): boolean {
  return countSeatedCrates(crates, goalMap, colorMatched) === crates.length;
}

/**
 * Corner deadlock check: a crate NOT on a valid goal trapped between two perpendicular
 * non-floor cells (walls/outside) can never be pulled out in standard Sokoban.
 */
export function isCrateCornerDeadlocked(
  crate: CratePosState,
  floorSet: ReadonlySet<string>,
  goalMap: ReadonlyMap<string, SokobanGoalDef>,
  colorMatched: boolean
): boolean {
  if (isCrateOnValidGoal(crate, goalMap, colorMatched)) return false;
  const blocked = (x: number, y: number) => !floorSet.has(posKey(x, y));
  const up = blocked(crate.x, crate.y - 1);
  const down = blocked(crate.x, crate.y + 1);
  const left = blocked(crate.x - 1, crate.y);
  const right = blocked(crate.x + 1, crate.y);
  return (up && left) || (up && right) || (down && left) || (down && right);
}

export interface StepOutcome {
  moved: boolean;
  pushedCrateId?: string;
  seatedGoal?: boolean;
  nextPlayer: GridPos;
  nextCrates: CratePosState[];
}

export function tryStep(
  floorSet: ReadonlySet<string>,
  goalMap: ReadonlyMap<string, SokobanGoalDef>,
  colorMatched: boolean,
  player: GridPos,
  crates: readonly CratePosState[],
  dir: DirKey
): StepOutcome {
  const d = DIR_DELTA[dir];
  const nx = player.x + d.x;
  const ny = player.y + d.y;

  if (!floorSet.has(posKey(nx, ny))) {
    return { moved: false, nextPlayer: player, nextCrates: [...crates] };
  }

  const crateIdx = crates.findIndex((c) => c.x === nx && c.y === ny);
  if (crateIdx < 0) {
    return { moved: true, nextPlayer: { x: nx, y: ny }, nextCrates: [...crates] };
  }

  const bx = nx + d.x;
  const by = ny + d.y;
  if (!floorSet.has(posKey(bx, by))) {
    return { moved: false, nextPlayer: player, nextCrates: [...crates] };
  }
  if (crates.some((c) => c.x === bx && c.y === by)) {
    return { moved: false, nextPlayer: player, nextCrates: [...crates] };
  }

  const updated = crates.map((c, i) => (i === crateIdx ? { ...c, x: bx, y: by } : c));
  const movedCrate = updated[crateIdx];
  return {
    moved: true,
    pushedCrateId: movedCrate.id,
    seatedGoal: isCrateOnValidGoal(movedCrate, goalMap, colorMatched),
    nextPlayer: { x: nx, y: ny },
    nextCrates: updated
  };
}

/**
 * BFS shortest path for tap-to-walk on empty floor tiles (does not push crates).
 */
export function findWalkPathBFS(
  floorSet: ReadonlySet<string>,
  crates: readonly CratePosState[],
  start: GridPos,
  target: GridPos
): DirKey[] | null {
  if (start.x === target.x && start.y === target.y) return [];
  const tKey = posKey(target.x, target.y);
  if (!floorSet.has(tKey)) return null;

  const crateSet = new Set(crates.map((c) => posKey(c.x, c.y)));
  if (crateSet.has(tKey)) return null;

  const sKey = posKey(start.x, start.y);
  const visited = new Set<string>([sKey]);
  const queue: Array<{ x: number; y: number; path: DirKey[] }> = [{ x: start.x, y: start.y, path: [] }];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const dir of ALL_DIRS) {
      const d = DIR_DELTA[dir];
      const nx = cur.x + d.x;
      const ny = cur.y + d.y;
      const nk = posKey(nx, ny);
      if (visited.has(nk) || !floorSet.has(nk) || crateSet.has(nk)) continue;
      const nextPath = [...cur.path, dir];
      if (nk === tKey) return nextPath;
      visited.add(nk);
      queue.push({ x: nx, y: ny, path: nextPath });
    }
  }
  return null;
}

/**
 * Bounded BFS solver providing a smart Hint move (next push/step toward winning).
 * Distinguishes between solvable next step vs corner-deadlocked state.
 */
export function findHintMoveBFS(
  level: SokobanLevelDef,
  floorSet: ReadonlySet<string>,
  goalMap: ReadonlyMap<string, SokobanGoalDef>,
  player: GridPos,
  crates: readonly CratePosState[],
  maxNodes = 18000
): SokobanHintResult | null {
  if (isSokobanSolved(crates, goalMap, level.colorMatched)) return null;

  // Immediate corner deadlock check
  for (const c of crates) {
    if (isCrateCornerDeadlocked(c, floorSet, goalMap, level.colorMatched)) {
      return { deadlocked: true, crateId: c.id };
    }
  }

  const encode = (p: GridPos, cs: readonly CratePosState[]): string => {
    const sorted = cs
      .map((c) => (level.colorMatched ? `${c.color}:${c.x},${c.y}` : `${c.x},${c.y}`))
      .sort()
      .join('|');
    return `${p.x},${p.y}#${sorted}`;
  };

  interface Node {
    player: GridPos;
    crates: CratePosState[];
    firstDir: DirKey | null;
    firstPushCrateId?: string;
    firstPushPos?: GridPos;
  }

  const startKey = encode(player, crates);
  const visited = new Set<string>([startKey]);
  const queue: Node[] = [{ player, crates: [...crates], firstDir: null }];
  let head = 0;

  while (head < queue.length && visited.size < maxNodes) {
    const node = queue[head++];

    for (const dir of ALL_DIRS) {
      const res = tryStep(floorSet, goalMap, level.colorMatched, node.player, node.crates, dir);
      if (!res.moved) continue;

      // Prune obvious corner deadlocks caused by pushes
      if (res.pushedCrateId) {
        const pushed = res.nextCrates.find((c) => c.id === res.pushedCrateId)!;
        if (isCrateCornerDeadlocked(pushed, floorSet, goalMap, level.colorMatched)) {
          continue;
        }
      }

      const nextFirstDir = node.firstDir ?? dir;
      const nextFirstPushCrateId =
        node.firstPushCrateId ?? (res.pushedCrateId ? res.pushedCrateId : undefined);
      const nextFirstPushPos =
        node.firstPushPos ?? (res.pushedCrateId ? { x: res.nextPlayer.x, y: res.nextPlayer.y } : undefined);

      if (isSokobanSolved(res.nextCrates, goalMap, level.colorMatched)) {
        return {
          deadlocked: false,
          dir: nextFirstDir,
          crateId: nextFirstPushCrateId,
          pushPos: nextFirstPushPos
        };
      }

      const k = encode(res.nextPlayer, res.nextCrates);
      if (!visited.has(k)) {
        visited.add(k);
        queue.push({
          player: res.nextPlayer,
          crates: res.nextCrates,
          firstDir: nextFirstDir,
          firstPushCrateId: nextFirstPushCrateId,
          firstPushPos: nextFirstPushPos
        });
      }
    }
  }

  // Fallback: if bounded BFS hit budget, return null (or deadlocked if any crate is stuck)
  return visited.size < maxNodes ? { deadlocked: true } : null;
}
