import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '../src/sokoban/levels.json');

const PALETTE = [
  '#2563EB', // Cobalt Blue
  '#F59E0B', // Sunny Amber
  '#16A34A', // Emerald Green
  '#E11D48', // Coral Red
  '#7C3AED', // Vivid Violet
  '#0891B2', // Cyan Teal
  '#F97316'  // Tangerine
];

const DIRS = [
  { dx: 0, dy: -1 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 0 },
  { dx: 1, dy: 0 }
];

const key = (x, y) => `${x},${y}`;

function createRng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseTemplate(rows) {
  const height = rows.length;
  const width = Math.max(...rows.map((r) => r.length));
  const floors = [];
  const walls = [];
  const floorSet = new Set();

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ch = rows[y][x] ?? ' ';
      if (ch === '.') {
        floors.push({ x, y });
        floorSet.add(key(x, y));
      } else if (ch === '#') {
        walls.push({ x, y });
      }
    }
  }
  return { width, height, floors, walls, floorSet };
}

function isCornerDeadlock(x, y, floorSet, goalSet) {
  if (goalSet.has(key(x, y))) return false;
  const blocked = (cx, cy) => !floorSet.has(key(cx, cy));
  return (
    (blocked(x, y - 1) && blocked(x - 1, y)) ||
    (blocked(x, y - 1) && blocked(x + 1, y)) ||
    (blocked(x, y + 1) && blocked(x - 1, y)) ||
    (blocked(x, y + 1) && blocked(x + 1, y))
  );
}

/** Fast bounded BFS solver to compute exact optimal move count from a candidate level. */
function solveMinMoves(floorSet, goals, playerStart, crates, colorMatched, maxNodes = 25000) {
  const goalMap = new Map(goals.map((g) => [key(g.x, g.y), g]));
  const goalSet = new Set(goalMap.keys());

  const isSolved = (cs) =>
    cs.every((c) => {
      const g = goalMap.get(key(c.x, c.y));
      return g && (!colorMatched || g.color === c.color);
    });

  if (isSolved(crates)) return 0;

  const encode = (p, cs) => {
    const body = cs
      .map((c) => (colorMatched ? `${c.color}:${c.x},${c.y}` : `${c.x},${c.y}`))
      .sort()
      .join('|');
    return `${p.x},${p.y}#${body}`;
  };

  const visited = new Set([encode(playerStart, crates)]);
  const queue = [{ p: playerStart, cs: crates, d: 0 }];
  let head = 0;

  while (head < queue.length && visited.size < maxNodes) {
    const cur = queue[head++];
    for (const { dx, dy } of DIRS) {
      const nx = cur.p.x + dx;
      const ny = cur.p.y + dy;
      if (!floorSet.has(key(nx, ny))) continue;
      const ci = cur.cs.findIndex((c) => c.x === nx && c.y === ny);
      let nextCs = cur.cs;
      if (ci >= 0) {
        const bx = nx + dx;
        const by = ny + dy;
        if (!floorSet.has(key(bx, by))) continue;
        if (cur.cs.some((c) => c.x === bx && c.y === by)) continue;
        if (!colorMatched && isCornerDeadlock(bx, by, floorSet, goalSet)) continue;
        if (colorMatched) {
          const movedColor = cur.cs[ci].color;
          const g = goalMap.get(key(bx, by));
          const blocked = (tx, ty) => !floorSet.has(key(tx, ty));
          const corner =
            (blocked(bx, by - 1) && blocked(bx - 1, by)) ||
            (blocked(bx, by - 1) && blocked(bx + 1, by)) ||
            (blocked(bx, by + 1) && blocked(bx - 1, by)) ||
            (blocked(bx, by + 1) && blocked(bx + 1, by));
          if (corner && (!g || g.color !== movedColor)) continue;
        }
        nextCs = cur.cs.map((c, idx) => (idx === ci ? { ...c, x: bx, y: by } : c));
      }
      if (isSolved(nextCs)) return cur.d + 1;
      const k = encode({ x: nx, y: ny }, nextCs);
      if (!visited.has(k)) {
        visited.add(k);
        queue.push({ p: { x: nx, y: ny }, cs: nextCs, d: cur.d + 1 });
      }
    }
  }
  return -1; // Exceeded search budget
}

/**
 * Reverse-pull generator:
 * Starts at the solved state (all crates sitting on goals) and executes legal backward
 * pulls/steps, guaranteeing 100% solvability. Verifies exact shortest move count via BFS.
 */
function generateLevel(spec) {
  const rng = createRng(20261225 + spec.id * 4099);
  const room = parseTemplate(spec.rows);
  const { width, height, floors, walls, floorSet } = room;

  let best = null;
  let bestScore = -1;

  for (let trial = 0; trial < 220; trial++) {
    // Pick distinct goal cells preferring walkable non-cramped tiles
    const pool = [...floors];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const goalCells = pool.slice(0, spec.crates);
    const colorOffset = Math.floor(rng() * PALETTE.length);
    const goals = goalCells.map((p, i) => ({
      x: p.x,
      y: p.y,
      color: spec.colorMatched ? PALETTE[(i + colorOffset) % PALETTE.length] : undefined
    }));

    const initCrates = goals.map((g, i) => ({
      id: `c${i + 1}`,
      x: g.x,
      y: g.y,
      color: spec.colorMatched ? g.color : PALETTE[(i + colorOffset) % PALETTE.length]
    }));

    const occupied = () => new Set(initCrates.map((c) => key(c.x, c.y)));
    const freeFloors = floors.filter((f) => !occupied().has(key(f.x, f.y)));
    if (freeFloors.length === 0) continue;

    let player = { ...freeFloors[Math.floor(rng() * freeFloors.length)] };
    const crates = initCrates.map((c) => ({ ...c }));

    // Reverse pull walk
    const steps = spec.pullSteps + Math.floor(rng() * 14);
    let lastDir = -1;
    let pullCount = 0;

    for (let s = 0; s < steps; s++) {
      const crateSet = new Set(crates.map((c) => key(c.x, c.y)));
      const candidates = [];

      for (let di = 0; di < 4; di++) {
        const { dx, dy } = DIRS[di];
        // Player backs up from (px,py) to (px - dx, py - dy)
        const bx = player.x - dx;
        const by = player.y - dy;
        if (!floorSet.has(key(bx, by)) || crateSet.has(key(bx, by))) continue;

        // Check if a crate is right in front at (px + dx, py + dy) to pull
        const fx = player.x + dx;
        const fy = player.y + dy;
        const pullIdx = crates.findIndex((c) => c.x === fx && c.y === fy);

        // Favor pulling over empty wandering so puzzles get rich & crisp
        const isOpposite = lastDir >= 0 && DIRS[lastDir].dx === -dx && DIRS[lastDir].dy === -dy;
        if (pullIdx >= 0) {
          candidates.push({ di, bx, by, pullIdx, weight: isOpposite ? 1.5 : 8 });
        } else {
          candidates.push({ di, bx, by, pullIdx: -1, weight: isOpposite ? 0.4 : 1.4 });
        }
      }

      if (candidates.length === 0) break;
      const sumW = candidates.reduce((acc, c) => acc + c.weight, 0);
      let r = rng() * sumW;
      let pick = candidates[candidates.length - 1];
      for (const c of candidates) {
        r -= c.weight;
        if (r <= 0) {
          pick = c;
          break;
        }
      }

      if (pick.pullIdx >= 0) {
        crates[pick.pullIdx].x = player.x;
        crates[pick.pullIdx].y = player.y;
        pullCount += 1;
      }
      player = { x: pick.bx, y: pick.by };
      lastDir = pick.di;
    }

    if (pullCount < spec.minPulls) continue;

    // Avoid starting with all or too many crates already seated on goals
    const goalMap = new Map(goals.map((g) => [key(g.x, g.y), g]));
    const seatedAtStart = crates.filter((c) => {
      const g = goalMap.get(key(c.x, c.y));
      return g && (!spec.colorMatched || g.color === c.color);
    }).length;
    if (spec.crates >= 2 && seatedAtStart >= spec.crates - 1 && spec.id > 3) continue;
    if (seatedAtStart === spec.crates) continue;

    const minMoves = solveMinMoves(floorSet, goals, player, crates, spec.colorMatched, 60000);
    if (minMoves < spec.minMoves) continue;
    if (minMoves > spec.maxMoves) continue;

    const unseatedScore = (spec.crates - seatedAtStart) * 5 + minMoves;
    if (unseatedScore > bestScore) {
      bestScore = unseatedScore;
      best = {
        levelId: spec.id,
        name: spec.name,
        width,
        height,
        colorMatched: spec.colorMatched,
        floors,
        walls,
        playerStart: player,
        goals,
        crates: crates.map((c) => ({
          id: c.id,
          x: c.x,
          y: c.y,
          color: c.color,
          colorMatched: spec.colorMatched || undefined
        })),
        minMoves
      };
      if (seatedAtStart === 0 && minMoves >= spec.idealMoves) break;
    }
  }

  if (!best) {
    // Relax slightly for ultra-small rooms so every level still finds a clean verified solution
    throw new Error(`Failed to generate Sokoban Lv.${spec.id} (${spec.name})`);
  }
  return best;
}

// Clean mobile-friendly room silhouettes (max 7x7 so pieces read large and tactile!)
const ROOMS = {
  box5: [
    '#####',
    '#...#',
    '#...#',
    '#...#',
    '#####'
  ],
  wide6x5: [
    '######',
    '#....#',
    '#....#',
    '#....#',
    '######'
  ],
  lRoom: [
    '##### ',
    '#...# ',
    '#...##',
    '#....#',
    '#....#',
    '######'
  ],
  pillar6: [
    '#######',
    '#.....#',
    '#.##..#',
    '#.....#',
    '#.....#',
    '#######'
  ],
  cross: [
    ' #### ',
    '##..##',
    '#....#',
    '#....#',
    '##..##',
    ' #### '
  ],
  twin: [
    '#######',
    '#..#..#',
    '#.....#',
    '#.....#',
    '#######'
  ],
  donut: [
    '#######',
    '#.....#',
    '#..#..#',
    '#.....#',
    '#.....#',
    '#######'
  ],
  hRoom: [
    '#######',
    '#..#..#',
    '#.....#',
    '#.....#',
    '#..#..#',
    '#######'
  ],
  stair: [
    '#####  ',
    '#...## ',
    '#....##',
    '##....#',
    ' #....#',
    ' ######'
  ],
  arena: [
    '#######',
    '#.....#',
    '#.#.#.#',
    '#.....#',
    '#.....#',
    '#######'
  ],
  maze6: [
    '#######',
    '#.....#',
    '#.#...#',
    '#...#.#',
    '#.....#',
    '#######'
  ],
  corridor: [
    '#######',
    '#.....#',
    '#.#.#.#',
    '#.....#',
    '#..#..#',
    '#######'
  ],
  plus7: [
    '  ###  ',
    '###.###',
    '#.....#',
    '#..#..#',
    '#.....#',
    '###.###',
    '  ###  '
  ],
  vault: [
    '#######',
    '#..#..#',
    '#.....#',
    '##...##',
    '#.....#',
    '#######'
  ]
};

const SPECS = [
  // Stage 1: 基础关 01–10 (全部开放)
  { id: 1, name: '起步一推', rows: ROOMS.box5, crates: 1, pullSteps: 8, minPulls: 2, minMoves: 3, idealMoves: 5, maxMoves: 12, colorMatched: false },
  { id: 2, name: '双箱小院', rows: ROOMS.wide6x5, crates: 2, pullSteps: 14, minPulls: 3, minMoves: 4, idealMoves: 7, maxMoves: 16, colorMatched: false },
  { id: 3, name: '转角驿站', rows: ROOMS.wide6x5, crates: 2, pullSteps: 18, minPulls: 4, minMoves: 6, idealMoves: 9, maxMoves: 18, colorMatched: false },
  { id: 4, name: 'L型仓库', rows: ROOMS.lRoom, crates: 2, pullSteps: 20, minPulls: 5, minMoves: 7, idealMoves: 10, maxMoves: 20, colorMatched: false },
  { id: 5, name: '双柱大厅', rows: ROOMS.pillar6, crates: 2, pullSteps: 22, minPulls: 5, minMoves: 7, idealMoves: 11, maxMoves: 20, colorMatched: false },
  { id: 6, name: '三箱齐聚', rows: ROOMS.wide6x5, crates: 3, pullSteps: 22, minPulls: 5, minMoves: 7, idealMoves: 11, maxMoves: 22, colorMatched: false },
  { id: 7, name: '十字中庭', rows: ROOMS.cross, crates: 2, pullSteps: 24, minPulls: 5, minMoves: 8, idealMoves: 12, maxMoves: 22, colorMatched: false },
  { id: 8, name: '双室通道', rows: ROOMS.twin, crates: 2, pullSteps: 24, minPulls: 5, minMoves: 8, idealMoves: 12, maxMoves: 22, colorMatched: false },
  { id: 9, name: '绕柱回廊', rows: ROOMS.donut, crates: 3, pullSteps: 26, minPulls: 6, minMoves: 9, idealMoves: 13, maxMoves: 24, colorMatched: false },
  { id: 10, name: '阶梯庭院', rows: ROOMS.stair, crates: 3, pullSteps: 26, minPulls: 6, minMoves: 9, idealMoves: 14, maxMoves: 26, colorMatched: false },

  // Stage 2: 进阶关 11–20 (逐关解锁)
  { id: 11, name: '狭窄走廊', rows: ROOMS.lRoom, crates: 3, pullSteps: 28, minPulls: 6, minMoves: 9, idealMoves: 14, maxMoves: 26, colorMatched: false },
  { id: 12, name: '对称双门', rows: ROOMS.hRoom, crates: 3, pullSteps: 28, minPulls: 6, minMoves: 10, idealMoves: 15, maxMoves: 26, colorMatched: false },
  { id: 13, name: '双石阵列', rows: ROOMS.arena, crates: 3, pullSteps: 30, minPulls: 6, minMoves: 10, idealMoves: 15, maxMoves: 26, colorMatched: false },
  { id: 14, name: '斜纹迷阵', rows: ROOMS.maze6, crates: 3, pullSteps: 30, minPulls: 6, minMoves: 10, idealMoves: 15, maxMoves: 28, colorMatched: false },
  { id: 15, name: '四箱初探', rows: ROOMS.wide6x5, crates: 4, pullSteps: 28, minPulls: 6, minMoves: 10, idealMoves: 15, maxMoves: 28, colorMatched: false },
  { id: 16, name: '中央金库', rows: ROOMS.vault, crates: 3, pullSteps: 30, minPulls: 6, minMoves: 10, idealMoves: 16, maxMoves: 28, colorMatched: false },
  { id: 17, name: '十字三箱', rows: ROOMS.cross, crates: 3, pullSteps: 30, minPulls: 6, minMoves: 10, idealMoves: 16, maxMoves: 28, colorMatched: false },
  { id: 18, name: '环岛四箱', rows: ROOMS.donut, crates: 4, pullSteps: 32, minPulls: 7, minMoves: 11, idealMoves: 17, maxMoves: 30, colorMatched: false },
  { id: 19, name: '星形回廊', rows: ROOMS.plus7, crates: 3, pullSteps: 32, minPulls: 7, minMoves: 11, idealMoves: 17, maxMoves: 30, colorMatched: false },
  { id: 20, name: '双室合流', rows: ROOMS.twin, crates: 3, pullSteps: 32, minPulls: 7, minMoves: 11, idealMoves: 17, maxMoves: 30, colorMatched: false },

  // Stage 3: 迷宫大师 21–30 (逐关解锁)
  { id: 21, name: '双柱四箱', rows: ROOMS.pillar6, crates: 4, pullSteps: 22, minPulls: 6, minMoves: 10, idealMoves: 16, maxMoves: 32, colorMatched: false },
  { id: 22, name: '回廊瓶颈', rows: ROOMS.hRoom, crates: 4, pullSteps: 22, minPulls: 6, minMoves: 10, idealMoves: 16, maxMoves: 32, colorMatched: false },
  { id: 23, name: '曲径通幽', rows: ROOMS.maze6, crates: 4, pullSteps: 22, minPulls: 6, minMoves: 10, idealMoves: 16, maxMoves: 32, colorMatched: false },
  { id: 24, name: '阶梯四重', rows: ROOMS.stair, crates: 4, pullSteps: 22, minPulls: 6, minMoves: 10, idealMoves: 16, maxMoves: 34, colorMatched: false },
  { id: 25, name: '双壁竞技', rows: ROOMS.arena, crates: 4, pullSteps: 22, minPulls: 6, minMoves: 10, idealMoves: 17, maxMoves: 34, colorMatched: false },
  { id: 26, name: '深渊金库', rows: ROOMS.vault, crates: 4, pullSteps: 22, minPulls: 6, minMoves: 10, idealMoves: 17, maxMoves: 34, colorMatched: false },
  { id: 27, name: '暗道穿行', rows: ROOMS.corridor, crates: 3, pullSteps: 24, minPulls: 7, minMoves: 11, idealMoves: 17, maxMoves: 34, colorMatched: false },
  { id: 28, name: '双室四箱', rows: ROOMS.twin, crates: 4, pullSteps: 20, minPulls: 5, minMoves: 9, idealMoves: 15, maxMoves: 34, colorMatched: false },
  { id: 29, name: '星阵四子', rows: ROOMS.plus7, crates: 4, pullSteps: 18, minPulls: 5, minMoves: 9, idealMoves: 15, maxMoves: 36, colorMatched: false },
  { id: 30, name: '五箱围城', rows: ROOMS.donut, crates: 5, pullSteps: 18, minPulls: 5, minMoves: 9, idealMoves: 15, maxMoves: 36, colorMatched: false },

  // Stage 4: 彩盒对位 31–40 (同色箱入同色槽!)
  { id: 31, name: '双色初遇', rows: ROOMS.wide6x5, crates: 2, pullSteps: 16, minPulls: 4, minMoves: 5, idealMoves: 9, maxMoves: 20, colorMatched: true },
  { id: 32, name: '蓝黄错位', rows: ROOMS.lRoom, crates: 2, pullSteps: 18, minPulls: 5, minMoves: 6, idealMoves: 11, maxMoves: 22, colorMatched: true },
  { id: 33, name: '三色彩盒', rows: ROOMS.wide6x5, crates: 3, pullSteps: 18, minPulls: 5, minMoves: 7, idealMoves: 12, maxMoves: 24, colorMatched: true },
  { id: 34, name: '色块转角', rows: ROOMS.lRoom, crates: 3, pullSteps: 20, minPulls: 5, minMoves: 8, idealMoves: 13, maxMoves: 26, colorMatched: true },
  { id: 35, name: '双柱配对', rows: ROOMS.pillar6, crates: 3, pullSteps: 20, minPulls: 5, minMoves: 8, idealMoves: 13, maxMoves: 26, colorMatched: true },
  { id: 36, name: '虹桥过道', rows: ROOMS.twin, crates: 3, pullSteps: 20, minPulls: 6, minMoves: 8, idealMoves: 14, maxMoves: 28, colorMatched: true },
  { id: 37, name: '斜阵彩盒', rows: ROOMS.maze6, crates: 3, pullSteps: 22, minPulls: 6, minMoves: 9, idealMoves: 14, maxMoves: 28, colorMatched: true },
  { id: 38, name: '环岛三色', rows: ROOMS.donut, crates: 3, pullSteps: 22, minPulls: 6, minMoves: 9, idealMoves: 14, maxMoves: 30, colorMatched: true },
  { id: 39, name: '金库对位', rows: ROOMS.vault, crates: 4, pullSteps: 20, minPulls: 6, minMoves: 9, idealMoves: 15, maxMoves: 32, colorMatched: true },
  { id: 40, name: '彩虹终章', rows: ROOMS.hRoom, crates: 4, pullSteps: 20, minPulls: 6, minMoves: 9, idealMoves: 16, maxMoves: 34, colorMatched: true }
];

const levels = [];
for (const spec of SPECS) {
  const lvl = generateLevel(spec);
  levels.push(lvl);
  console.log(
    `Box Lv.${String(lvl.levelId).padStart(2, '0')} ${lvl.name} | color=${lvl.colorMatched ? 'Y' : 'N'} crates=${lvl.crates.length} minMoves=${lvl.minMoves} (${lvl.width}x${lvl.height})`
  );
}

fs.writeFileSync(OUT_PATH, JSON.stringify(levels, null, 0));
const stat = fs.statSync(OUT_PATH);
console.log(`\nSaved ${levels.length} verified Sokoban levels to ${OUT_PATH} (${(stat.size / 1024).toFixed(2)} KB raw)`);
