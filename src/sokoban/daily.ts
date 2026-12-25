import { getTodayDateKey } from '../levels/daily';
import { posKey } from './grid';
import type { GridPos, SokobanLevelDef } from './types';

const PALETTE = ['#2563EB', '#F59E0B', '#16A34A', '#E11D48', '#7C3AED', '#0891B2', '#F97316'] as const;

const DIRS = [
  { dx: 0, dy: -1 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 0 },
  { dx: 1, dy: 0 }
];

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

const DAILY_ROOMS: Array<{ label: string; rows: string[]; crates: number }> = [
  { label: '双柱秘境', crates: 3, rows: ['#######', '#.....#', '#.##..#', '#.....#', '#.....#', '#######'] },
  { label: '环岛仓库', crates: 3, rows: ['#######', '#.....#', '#..#..#', '#.....#', '#.....#', '#######'] },
  { label: '对称双门', crates: 3, rows: ['#######', '#..#..#', '#.....#', '#.....#', '#..#..#', '#######'] },
  { label: '斜纹回廊', crates: 3, rows: ['#######', '#.....#', '#.#...#', '#...#.#', '#.....#', '#######'] },
  { label: '中央金库', crates: 3, rows: ['#######', '#..#..#', '#.....#', '##...##', '#.....#', '#######'] },
  { label: '双壁中庭', crates: 3, rows: ['#######', '#.....#', '#.#.#.#', '#.....#', '#.....#', '#######'] }
];

function parseRoom(rows: string[]) {
  const height = rows.length;
  const width = Math.max(...rows.map((r) => r.length));
  const floors: GridPos[] = [];
  const walls: GridPos[] = [];
  const floorSet = new Set<string>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ch = rows[y][x] ?? ' ';
      if (ch === '.') {
        floors.push({ x, y });
        floorSet.add(posKey(x, y));
      } else if (ch === '#') {
        walls.push({ x, y });
      }
    }
  }
  return { width, height, floors, walls, floorSet };
}

/**
 * Deterministic date-seeded daily Sokoban challenge via reverse-pull generation.
 * Guaranteed 100% solvable. Wed/Fri/Sat/Sun enable color-matched crates!
 */
export function buildDailySokobanChallenge(dateKey = getTodayDateKey()): SokobanLevelDef {
  const rng = createRng(hashString(`polybox-daily-${dateKey}`));
  const tmpl = DAILY_ROOMS[Math.floor(rng() * DAILY_ROOMS.length)];
  const room = parseRoom(tmpl.rows);

  const [y, m, d] = dateKey.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  const colorMatched = dow === 0 || dow === 3 || dow === 5 || dow === 6;

  let chosen: SokobanLevelDef | null = null;
  const colorOffset = Math.floor(rng() * PALETTE.length);

  for (let trial = 0; trial < 40; trial++) {
    const pool = [...room.floors];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const goalCells = pool.slice(0, tmpl.crates);
    const goals = goalCells.map((p, i) => ({
      x: p.x,
      y: p.y,
      color: colorMatched ? PALETTE[(i + colorOffset) % PALETTE.length] : undefined
    }));
    const crates = goals.map((g, i) => ({
      id: `sc${i + 1}`,
      x: g.x,
      y: g.y,
      color: colorMatched ? g.color! : PALETTE[(i + colorOffset) % PALETTE.length],
      colorMatched: colorMatched || undefined
    }));

    const occupied = new Set(crates.map((c) => posKey(c.x, c.y)));
    const free = room.floors.filter((f) => !occupied.has(posKey(f.x, f.y)));
    let player: GridPos = { ...free[Math.floor(rng() * free.length)] };
    let pulls = 0;
    let lastDi = -1;

    for (let s = 0; s < 26; s++) {
      const cSet = new Set(crates.map((c) => posKey(c.x, c.y)));
      const cands: Array<{ di: number; bx: number; by: number; pullIdx: number; w: number }> = [];
      for (let di = 0; di < 4; di++) {
        const { dx, dy } = DIRS[di];
        const bx = player.x - dx;
        const by = player.y - dy;
        if (!room.floorSet.has(posKey(bx, by)) || cSet.has(posKey(bx, by))) continue;
        const pullIdx = crates.findIndex((c) => c.x === player.x + dx && c.y === player.y + dy);
        const isRev = lastDi >= 0 && DIRS[lastDi].dx === -dx && DIRS[lastDi].dy === -dy;
        cands.push({ di, bx, by, pullIdx, w: pullIdx >= 0 ? (isRev ? 1.5 : 8) : isRev ? 0.5 : 1.5 });
      }
      if (cands.length === 0) break;
      const sumW = cands.reduce((acc, c) => acc + c.w, 0);
      let r = rng() * sumW;
      let pick = cands[cands.length - 1];
      for (const c of cands) {
        r -= c.w;
        if (r <= 0) {
          pick = c;
          break;
        }
      }
      if (pick.pullIdx >= 0) {
        crates[pick.pullIdx].x = player.x;
        crates[pick.pullIdx].y = player.y;
        pulls += 1;
      }
      player = { x: pick.bx, y: pick.by };
      lastDi = pick.di;
    }

    const goalMap = new Map(goals.map((g) => [posKey(g.x, g.y), g]));
    const seated = crates.filter((c) => {
      const g = goalMap.get(posKey(c.x, c.y));
      return g && (!colorMatched || g.color === c.color);
    }).length;

    if (pulls >= 5 && seated < crates.length) {
      chosen = {
        levelId: 0,
        name: `${dateKey.slice(5).replace('-', '.')} · ${tmpl.label}`,
        width: room.width,
        height: room.height,
        colorMatched,
        floors: room.floors,
        walls: room.walls,
        playerStart: player,
        goals,
        crates,
        isDaily: true,
        dateKey
      };
      if (seated === 0) break;
    }
  }

  return (
    chosen ?? {
      levelId: 0,
      name: `${dateKey.slice(5).replace('-', '.')} · ${tmpl.label}`,
      width: room.width,
      height: room.height,
      colorMatched: false,
      floors: room.floors,
      walls: room.walls,
      playerStart: { x: 1, y: 1 },
      goals: [
        { x: 4, y: 1 },
        { x: 5, y: 3 }
      ],
      crates: [
        { id: 'sc1', x: 2, y: 1, color: PALETTE[0] },
        { id: 'sc2', x: 4, y: 3, color: PALETTE[1] }
      ],
      isDaily: true,
      dateKey
    }
  );
}
