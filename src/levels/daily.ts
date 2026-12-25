import { cellKey, getEdgeNeighbors, isEdgeConnected, isValidTranslationParity, validateLevel } from '../core/triGrid';
import type { CellCoord, LevelDef, PieceDef } from '../core/types';

const PALETTE = ['#2563EB', '#F59E0B', '#16A34A', '#E11D48', '#7C3AED', '#0891B2', '#F97316'] as const;

export function getTodayDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function band(r: number, c0: number, c1: number): CellCoord[] {
  const out: CellCoord[] = [];
  for (let c = c0; c <= c1; c++) out.push([c, r]);
  return out;
}

function dedupe(cells: CellCoord[]): CellCoord[] {
  const m = new Map<string, CellCoord>();
  for (const cell of cells) m.set(cellKey(cell[0], cell[1]), cell);
  return Array.from(m.values());
}

function subtract(base: CellCoord[], hole: CellCoord[]): CellCoord[] {
  const hSet = new Set(hole.map(([c, r]) => cellKey(c, r)));
  return base.filter(([c, r]) => !hSet.has(cellKey(c, r)));
}

function hex(radius: number): CellCoord[] {
  const cells: CellCoord[] = [];
  for (let r = -radius; r < radius; r++) {
    const span = r < 0 ? radius + (r + radius) : radius + (radius - 1 - r);
    cells.push(...band(r, -span, span));
  }
  return cells;
}

function elongatedHex(extraCols: number): CellCoord[] {
  return [
    ...band(-2, -2, 2 + extraCols),
    ...band(-1, -3, 3 + extraCols),
    ...band(0, -3, 3 + extraCols),
    ...band(1, -2, 2 + extraCols)
  ];
}

const DAILY_TEMPLATES: Array<{ label: string; board: CellCoord[]; count: number; min: number; max: number }> = [
  { label: '星辰六边', board: hex(2), count: 5, min: 3, max: 6 },
  { label: '每日光环', board: subtract(hex(2), hex(1)), count: 5, min: 3, max: 4 },
  { label: '宝石菱窗', board: subtract(elongatedHex(2), hex(1)), count: 6, min: 3, max: 5 },
  {
    label: '双孔挑战',
    board: subtract(elongatedHex(4), [
      [-1, -1],
      [0, -1],
      [-1, 0],
      [0, 0],
      [3, -1],
      [4, -1],
      [3, 0],
      [4, 0]
    ]),
    count: 6,
    min: 4,
    max: 6
  },
  {
    label: '双翼皇冠',
    board: dedupe([...band(-1, 1, 1), ...band(-1, 3, 3), ...band(-1, 5, 5), ...band(0, 0, 6), ...band(1, 0, 6), ...band(2, 1, 5)]),
    count: 5,
    min: 3,
    max: 6
  },
  {
    label: '偏心天窗',
    board: subtract(hex(2), [
      [-1, -1],
      [0, -1],
      [-1, 0],
      [0, 0]
    ]),
    count: 5,
    min: 3,
    max: 5
  },
  {
    label: '长环星门',
    board: subtract(elongatedHex(3), [
      [0, -1],
      [1, -1],
      [2, -1],
      [0, 0],
      [1, 0],
      [2, 0]
    ]),
    count: 6,
    min: 3,
    max: 6
  }
];

function partitionBoard(
  boardCells: CellCoord[],
  targetCount: number,
  minSize: number,
  maxSize: number,
  rng: () => number
): CellCoord[][] | null {
  const boardMap = new Map(boardCells.map((c) => [cellKey(c[0], c[1]), c]));
  const total = boardCells.length;

  for (let attempt = 0; attempt < 220; attempt++) {
    const owner = new Map<string, number>();
    const groups: CellCoord[][] = [];
    const seeds: CellCoord[] = [boardCells[Math.floor(rng() * total)]];

    while (seeds.length < targetCount) {
      let best: CellCoord | null = null;
      let bestScore = -1;
      for (let s = 0; s < 12; s++) {
        const cand = boardCells[Math.floor(rng() * total)];
        if (seeds.some(([sc, sr]) => sc === cand[0] && sr === cand[1])) continue;
        let minD = Infinity;
        for (const [sc, sr] of seeds) {
          const d = Math.hypot((cand[0] - sc) * 0.5, (cand[1] - sr) * 0.866);
          if (d < minD) minD = d;
        }
        if (minD + rng() * 0.4 > bestScore) {
          bestScore = minD + rng() * 0.4;
          best = cand;
        }
      }
      if (!best) break;
      seeds.push(best);
    }
    if (seeds.length < targetCount) continue;

    seeds.forEach((seed, idx) => {
      groups.push([seed]);
      owner.set(cellKey(seed[0], seed[1]), idx);
    });

    const ideal = total / targetCount;
    let stuck = false;
    while (owner.size < total) {
      const frontier: Array<{ gi: number; cell: CellCoord; nk: string; weight: number }> = [];
      for (let gi = 0; gi < groups.length; gi++) {
        if (groups[gi].length >= maxSize) continue;
        for (const [c, r] of groups[gi]) {
          for (const [nc, nr] of getEdgeNeighbors(c, r)) {
            const nk = cellKey(nc, nr);
            if (boardMap.has(nk) && !owner.has(nk)) {
              frontier.push({
                gi,
                cell: [nc, nr],
                nk,
                weight: Math.max(0.2, ideal - groups[gi].length + 1.5) * (0.6 + rng())
              });
            }
          }
        }
      }
      if (frontier.length === 0) {
        stuck = true;
        break;
      }
      const sumW = frontier.reduce((s, f) => s + f.weight, 0);
      let pick = rng() * sumW;
      let chosen = frontier[frontier.length - 1];
      for (const f of frontier) {
        pick -= f.weight;
        if (pick <= 0) {
          chosen = f;
          break;
        }
      }
      if (!owner.has(chosen.nk)) {
        owner.set(chosen.nk, chosen.gi);
        groups[chosen.gi].push(chosen.cell);
      }
    }

    if (stuck || owner.size !== total) continue;
    if (groups.some((g) => g.length < minSize || g.length > maxSize || !isEdgeConnected(g))) continue;
    return groups;
  }
  return null;
}

function assignRainbowColors(groups: CellCoord[][], rng: () => number): string[] {
  const k = groups.length;
  const cellToPiece = new Map<string, number>();
  groups.forEach((cells, pi) => cells.forEach(([c, r]) => cellToPiece.set(cellKey(c, r), pi)));
  const adj = Array.from({ length: k }, () => new Set<number>());
  groups.forEach((cells, pi) => {
    for (const [c, r] of cells) {
      for (const [nc, nr] of getEdgeNeighbors(c, r)) {
        const other = cellToPiece.get(cellKey(nc, nr));
        if (other !== undefined && other !== pi) adj[pi].add(other);
      }
    }
  });
  const offset = Math.floor(rng() * PALETTE.length);
  const rotated = PALETTE.map((_, i) => PALETTE[(i + offset) % PALETTE.length]);
  const counts = new Map(rotated.map((c) => [c, 0]));
  const colors = new Array<string>(k).fill(rotated[0]);
  const order = Array.from({ length: k }, (_, i) => i).sort((a, b) => adj[b].size - adj[a].size);
  for (const pi of order) {
    const blocked = new Set<string>();
    for (const nb of adj[pi]) blocked.add(colors[nb]);
    const pool = rotated.filter((c) => !blocked.has(c));
    const list = pool.length > 0 ? pool : rotated;
    let pick = list[0];
    let minC = counts.get(pick) ?? 0;
    for (const c of list) {
      const cnt = counts.get(c) ?? 0;
      if (cnt < minC) {
        minC = cnt;
        pick = c;
      }
    }
    colors[pi] = pick;
    counts.set(pick, minC + 1);
  }
  return colors;
}

function toPieceDef(id: string, color: string, solCells: CellCoord[], allowRotation: boolean, rng: () => number): PieceDef {
  let minC = Infinity;
  let minR = Infinity;
  for (const [c, r] of solCells) {
    if (c < minC) minC = c;
    if (r < minR) minR = r;
  }
  let dc = minC;
  if (!isValidTranslationParity(dc, minR)) dc -= 1;
  return {
    id,
    color,
    cells: solCells.map(([c, r]) => [c - dc, r - minR]),
    initialRotation: allowRotation ? 1 + Math.floor(rng() * 5) : 0,
    solution: { anchor: [dc, minR], rotationSteps: 0 }
  };
}

/**
 * Generates today's deterministic Daily Challenge level.
 * Same YYYY-MM-DD always yields the exact same puzzle across devices.
 * Wed / Fri / Sat / Sun feature 60° rotation challenges for extra freshness!
 */
export function buildDailyChallenge(dateKey = getTodayDateKey()): LevelDef {
  const seed = hashString(`polytri-daily-${dateKey}`);
  const rng = createRng(seed);
  const template = DAILY_TEMPLATES[Math.floor(rng() * DAILY_TEMPLATES.length)];

  const [y, m, d] = dateKey.split('-').map(Number);
  const dayOfWeek = new Date(y, m - 1, d).getDay(); // 0=Sun..6=Sat
  const allowRotation = dayOfWeek === 0 || dayOfWeek === 3 || dayOfWeek === 5 || dayOfWeek === 6;

  let groups = partitionBoard(template.board, template.count, template.min, template.max, rng);
  if (!groups) {
    // Fallback to safe classic 18-cell ring split guaranteed to succeed
    groups = partitionBoard(DAILY_TEMPLATES[1].board, 5, 3, 4, createRng(20261225))!;
  }

  const colors = assignRainbowColors(groups, rng);
  const pieces = groups.map((cells, i) => toPieceDef(`d${i + 1}`, colors[i], cells, allowRotation, rng));

  const level: LevelDef = {
    levelId: 0,
    name: `${dateKey.slice(5).replace('-', '.')} · ${template.label}`,
    allowRotation,
    boardCells: template.board,
    pieces,
    isDaily: true,
    dateKey
  };

  if (import.meta.env?.DEV) {
    const res = validateLevel(level);
    if (!res.valid) console.error('[Daily challenge validation failed]', res.errors);
  }
  return level;
}

/** Compute consecutive daily challenge streak ending today (or yesterday if not played today yet). */
export function computeDailyStreak(clearedDates: readonly string[], todayKey = getTodayDateKey()): number {
  const set = new Set(clearedDates);
  const [y, m, d] = todayKey.split('-').map(Number);
  const cursor = new Date(y, m - 1, d);

  if (!set.has(todayKey)) {
    // Keep streak alive if player cleared yesterday and hasn't played today yet
    cursor.setDate(cursor.getDate() - 1);
    if (!set.has(getTodayDateKey(cursor))) return 0;
  }

  let streak = 0;
  while (set.has(getTodayDateKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}
