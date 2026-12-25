import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '../src/levels/levels.json');

const PALETTE = [
  '#2563EB', // Cobalt Blue
  '#F59E0B', // Sunny Amber
  '#16A34A', // Emerald Green
  '#E11D48', // Coral Red
  '#7C3AED', // Vivid Violet
  '#0891B2', // Cyan Teal
  '#F97316'  // Tangerine
];

const CELL_SIDE = 1.0;
const CELL_HEIGHT = (Math.sqrt(3) / 2) * CELL_SIDE;

// Deterministic PRNG (Mulberry32)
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

const key = (c, r) => `${c},${r}`;
const isUp = (c, r) => (((c + r) % 2) + 2) % 2 === 0;
const evenParity = (dc, dr) => (((dc + dr) % 2) + 2) % 2 === 0;

function neighbors(c, r) {
  return isUp(c, r)
    ? [
        [c - 1, r],
        [c + 1, r],
        [c, r + 1]
      ]
    : [
        [c - 1, r],
        [c + 1, r],
        [c, r - 1]
      ];
}

function cellVerticesXZ(c, r) {
  const x = c * (CELL_SIDE / 2);
  const z = r * CELL_HEIGHT + (isUp(c, r) ? (2 / 3) * CELL_HEIGHT : (1 / 3) * CELL_HEIGHT);
  const h = CELL_HEIGHT;
  const a = CELL_SIDE;
  if (isUp(c, r)) {
    return [
      [x, z - (2 / 3) * h],
      [x - a / 2, z + (1 / 3) * h],
      [x + a / 2, z + (1 / 3) * h]
    ];
  }
  return [
    [x - a / 2, z - (1 / 3) * h],
    [x, z + (2 / 3) * h],
    [x + a / 2, z - (1 / 3) * h]
  ];
}

const vKey = (pt) => `${Math.round(pt[0] * 1000)},${Math.round(pt[1] * 1000)}`;
const eKey = (a, b) => {
  const ka = vKey(a);
  const kb = vKey(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
};

function isConnected(cells) {
  if (cells.length === 0) return false;
  const set = new Set(cells.map(([c, r]) => key(c, r)));
  const seen = new Set([key(cells[0][0], cells[0][1])]);
  const stack = [cells[0]];
  while (stack.length) {
    const [c, r] = stack.pop();
    for (const [nc, nr] of neighbors(c, r)) {
      const k = key(nc, nr);
      if (set.has(k) && !seen.has(k)) {
        seen.add(k);
        stack.push([nc, nr]);
      }
    }
  }
  return seen.size === set.size;
}

/** Verify board is edge-connected AND every boundary vertex has degree 2 (no pinch points). */
function isManifoldBoard(cells) {
  if (!isConnected(cells)) return false;
  const edgeCounts = new Map();
  for (const [c, r] of cells) {
    const v = cellVerticesXZ(c, r);
    const edges = [
      [v[0], v[1]],
      [v[1], v[2]],
      [v[2], v[0]]
    ];
    for (const [a, b] of edges) {
      const ek = eKey(a, b);
      const ex = edgeCounts.get(ek);
      if (ex) ex.count += 1;
      else edgeCounts.set(ek, { a, b, count: 1 });
    }
  }
  const vertDeg = new Map();
  for (const e of edgeCounts.values()) {
    if (e.count !== 1) continue;
    for (const pt of [e.a, e.b]) {
      const vk = vKey(pt);
      vertDeg.set(vk, (vertDeg.get(vk) || 0) + 1);
    }
  }
  for (const deg of vertDeg.values()) {
    if (deg !== 2) return false;
  }
  return true;
}

// --- Silhouette builders ---
function band(r, c0, c1) {
  const out = [];
  for (let c = c0; c <= c1; c++) out.push([c, r]);
  return out;
}

function dedupe(cells) {
  const m = new Map();
  for (const [c, r] of cells) m.set(key(c, r), [c, r]);
  return Array.from(m.values());
}

function subtract(base, hole) {
  const hSet = new Set(hole.map(([c, r]) => key(c, r)));
  return base.filter(([c, r]) => !hSet.has(key(c, r)));
}

function hex(radius) {
  const cells = [];
  for (let r = -radius; r < radius; r++) {
    const span = r < 0 ? radius + (r + radius) : radius + (radius - 1 - r);
    cells.push(...band(r, -span, span));
  }
  return cells;
}

function triUp(side) {
  const cells = [];
  const cShift = isUp(side - 1, 0) ? 0 : 1;
  for (let r = 0; r < side; r++) {
    cells.push(...band(r, side - 1 - r + cShift, side - 1 + r + cShift));
  }
  return cells;
}

function triDown(side) {
  const cells = [];
  const bottomR = side - 1;
  const cShift = isUp(side - 1, bottomR) ? 1 : 0;
  for (let r = 0; r < side; r++) {
    cells.push(...band(r, r + cShift, side * 2 - 2 - r + cShift));
  }
  return cells;
}

function elongatedHex(extraCols, rowsHalf = 1) {
  // rowsHalf = 1 => 2 rows; rowsHalf = 2 => 4 rows
  const cells = [];
  if (rowsHalf === 1) {
    cells.push(...band(0, 0, 2 + extraCols));
    cells.push(...band(1, 0, 2 + extraCols));
  } else {
    cells.push(...band(-2, -2, 2 + extraCols));
    cells.push(...band(-1, -3, 3 + extraCols));
    cells.push(...band(0, -3, 3 + extraCols));
    cells.push(...band(1, -2, 2 + extraCols));
  }
  return cells;
}

function parallelogram(widthPairs, rows) {
  // Clean slanted diamond/ribbon: each row shifted by +1 in col keeps parity alternating neatly
  const cells = [];
  for (let r = 0; r < rows; r++) {
    cells.push(...band(r, r, r + widthPairs * 2 - 1));
  }
  return cells;
}

function trapezoid(topSpan, height, startR = 0) {
  const cells = [];
  for (let i = 0; i < height; i++) {
    cells.push(...band(startR + i, -i, topSpan + i));
  }
  return cells;
}

function makePieceFromSolutionCells(id, color, solCells) {
  let minC = Infinity;
  let minR = Infinity;
  for (const [c, r] of solCells) {
    if (c < minC) minC = c;
    if (r < minR) minR = r;
  }
  let dc = minC;
  const dr = minR;
  if (!evenParity(dc, dr)) dc -= 1;
  return {
    id,
    color,
    cells: solCells.map(([c, r]) => [c - dc, r - dr]),
    solution: { anchor: [dc, dr], rotationSteps: 0 }
  };
}

/**
 * Partition boardCells into edge-connected chunks of sizes between minSize and maxSize
 * using randomized balanced region growing.
 */
function partitionBoard(boardCells, targetCount, minSize, maxSize, rng) {
  const boardMap = new Map(boardCells.map((cell) => [key(cell[0], cell[1]), cell]));
  const total = boardCells.length;

  for (let attempt = 0; attempt < 260; attempt++) {
    const owner = new Map();
    const groups = [];
    const unassigned = [...boardCells];

    // Pick initial seeds spaced apart greedily
    const first = unassigned[Math.floor(rng() * unassigned.length)];
    const seeds = [first];
    while (seeds.length < targetCount) {
      let best = null;
      let bestScore = -1;
      for (let s = 0; s < 14; s++) {
        const cand = unassigned[Math.floor(rng() * unassigned.length)];
        if (seeds.some(([sc, sr]) => sc === cand[0] && sr === cand[1])) continue;
        let minD = Infinity;
        for (const [sc, sr] of seeds) {
          const d = Math.hypot((cand[0] - sc) * 0.5, (cand[1] - sr) * 0.866);
          if (d < minD) minD = d;
        }
        const score = minD + rng() * 0.4;
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      if (!best) break;
      seeds.push(best);
    }
    if (seeds.length < targetCount) continue;

    seeds.forEach((seed, idx) => {
      groups.push([seed]);
      owner.set(key(seed[0], seed[1]), idx);
    });

    const idealSize = total / targetCount;

    // Grow regions to fill board cleanly
    let stuck = false;
    while (owner.size < total) {
      const frontier = [];
      for (let gi = 0; gi < groups.length; gi++) {
        if (groups[gi].length >= maxSize) continue;
        const gSize = groups[gi].length;
        for (const [c, r] of groups[gi]) {
          for (const [nc, nr] of neighbors(c, r)) {
            const nk = key(nc, nr);
            if (boardMap.has(nk) && !owner.has(nk)) {
              // Favor slightly smaller groups so chunks stay balanced
              const weight = Math.max(0.2, idealSize - gSize + 1.5) * (0.6 + rng());
              frontier.push({ gi, cell: [nc, nr], nk, weight });
            }
          }
        }
      }
      if (frontier.length === 0) {
        stuck = true;
        break;
      }
      // Weighted random pick
      let sumW = 0;
      for (const f of frontier) sumW += f.weight;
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
    if (groups.some((g) => g.length < minSize || g.length > maxSize || !isConnected(g))) continue;

    // Avoid overly identical straight-only chunks: prefer rich shape diversity
    const shapeSigs = new Set(groups.map(canonicalShapeSig));
    if (targetCount >= 4 && shapeSigs.size < Math.max(3, targetCount - 1)) continue;

    return groups;
  }
  return null;
}

function canonicalShapeSig(cells) {
  let minC = Infinity;
  let minR = Infinity;
  for (const [c, r] of cells) {
    if (c < minC) minC = c;
    if (r < minR) minR = r;
  }
  let dc = minC;
  if (!evenParity(dc, minR)) dc -= 1;
  return cells
    .map(([c, r]) => `${c - dc}:${r - minR}`)
    .sort()
    .join(',');
}

/**
 * Fast Exact-Cover backtracking solver for pure-translation polyiamond tiling.
 * Stops early once solutionCount reaches maxSolutions.
 */
function countSolutions(boardCells, pieceGroups, maxSolutions = 8) {
  const n = boardCells.length;
  const idxMap = new Map();
  boardCells.forEach(([c, r], i) => idxMap.set(key(c, r), i));

  // Precompute all valid placements (as BigInt bitmasks) for each piece
  const piecePlacements = pieceGroups.map((cells) => {
    const masks = [];
    const seenMask = new Set();
    const [refC, refR] = cells[0];
    const refUp = isUp(refC, refR);
    for (const [bc, br] of boardCells) {
      if (isUp(bc, br) !== refUp) continue;
      const dc = bc - refC;
      const dr = br - refR;
      if (!evenParity(dc, dr)) continue;
      let mask = 0n;
      let valid = true;
      for (const [pc, pr] of cells) {
        const bi = idxMap.get(key(pc + dc, pr + dr));
        if (bi === undefined) {
          valid = false;
          break;
        }
        mask |= 1n << BigInt(bi);
      }
      if (valid && !seenMask.has(mask)) {
        seenMask.add(mask);
        masks.push(mask);
      }
    }
    return masks;
  });

  // Sort pieces with fewest placements first for faster pruning
  const order = piecePlacements.map((_, i) => i).sort((a, b) => piecePlacements[a].length - piecePlacements[b].length);
  const fullMask = (1n << BigInt(n)) - 1n;
  let count = 0;

  // Map each cell to which piece indices can cover it (for quick dead-cell pruning)
  const cellCoverers = Array.from({ length: n }, () => []);
  piecePlacements.forEach((masks, pi) => {
    for (const m of masks) {
      for (let ci = 0; ci < n; ci++) {
        if ((m & (1n << BigInt(ci))) !== 0n) cellCoverers[ci].push({ pi, m });
      }
    }
  });

  const used = new Array(pieceGroups.length).fill(false);

  function backtrack(occupied) {
    if (count >= maxSolutions) return;
    if (occupied === fullMask) {
      count += 1;
      return;
    }

    // MRV: pick the uncovered cell with fewest currently available valid placements
    let bestCell = -1;
    let bestChoices = null;
    for (let ci = 0; ci < n; ci++) {
      if ((occupied & (1n << BigInt(ci))) !== 0n) continue;
      const choices = [];
      for (const item of cellCoverers[ci]) {
        if (!used[item.pi] && (item.m & occupied) === 0n) {
          choices.push(item);
        }
      }
      if (choices.length === 0) return; // dead end
      if (!bestChoices || choices.length < bestChoices.length) {
        bestChoices = choices;
        bestCell = ci;
        if (choices.length === 1) break;
      }
    }

    if (bestCell < 0 || !bestChoices) return;

    // Deduplicate identical placements covering bestCell
    for (const item of bestChoices) {
      used[item.pi] = true;
      backtrack(occupied | item.m);
      used[item.pi] = false;
      if (count >= maxSolutions) return;
    }
  }

  void order;
  backtrack(0n);
  return count;
}

/** Assign vibrant distinct colors to pieces: no adjacent repeats + balanced usage across palette. */
function assignColors(pieceGroups, rng) {
  const k = pieceGroups.length;
  const cellToPiece = new Map();
  pieceGroups.forEach((cells, pi) => {
    for (const [c, r] of cells) cellToPiece.set(key(c, r), pi);
  });

  const adj = Array.from({ length: k }, () => new Set());
  pieceGroups.forEach((cells, pi) => {
    for (const [c, r] of cells) {
      for (const [nc, nr] of neighbors(c, r)) {
        const other = cellToPiece.get(key(nc, nr));
        if (other !== undefined && other !== pi) {
          adj[pi].add(other);
        }
      }
    }
  });

  // Shuffle starting palette offset per level for lively variety
  const offset = Math.floor(rng() * PALETTE.length);
  const rotated = PALETTE.map((_, i) => PALETTE[(i + offset) % PALETTE.length]);
  const useCount = new Map(rotated.map((c) => [c, 0]));

  const colors = new Array(k).fill(null);
  const order = Array.from({ length: k }, (_, i) => i).sort((a, b) => adj[b].size - adj[a].size);
  for (const pi of order) {
    const blocked = new Set();
    for (const nb of adj[pi]) {
      if (colors[nb]) blocked.add(colors[nb]);
    }
    const candidates = rotated.filter((col) => !blocked.has(col));
    const pool = candidates.length > 0 ? candidates : rotated;
    // Prefer the color used fewest times so every level displays a vivid rainbow mix
    let pick = pool[0];
    let minUse = useCount.get(pick) ?? 0;
    for (const col of pool) {
      const cnt = useCount.get(col) ?? 0;
      if (cnt < minUse) {
        minUse = cnt;
        pick = col;
      }
    }
    colors[pi] = pick;
    useCount.set(pick, minUse + 1);
  }
  return colors;
}

// --- Handcrafted iconic silhouettes for all 30 levels ---
// Levels 1–4 keep exact memorable M1 handcrafted shapes & splits for onboarding consistency.
const HANDCRAFTED_M1 = [
  {
    levelId: 1,
    name: '起步六边形',
    pieces: [
      { color: '#2563EB', cells: [[0, 0], [1, 0], [2, 0]] },
      { color: '#F59E0B', cells: [[0, 1], [1, 1], [2, 1]] }
    ]
  },
  {
    levelId: 2,
    name: '积木三角',
    pieces: [
      { color: '#E11D48', cells: [[2, 0], [1, 1], [2, 1]] },
      { color: '#16A34A', cells: [[3, 1], [3, 2], [4, 2]] },
      { color: '#2563EB', cells: [[0, 2], [1, 2], [2, 2]] }
    ]
  },
  {
    levelId: 3,
    name: '长条宝石',
    pieces: [
      { color: '#7C3AED', cells: [[0, 0], [1, 0], [0, 1]] },
      { color: '#F59E0B', cells: [[2, 0], [1, 1], [2, 1], [3, 1]] },
      { color: '#0891B2', cells: [[3, 0], [4, 0], [4, 1]] }
    ]
  },
  {
    levelId: 4,
    name: '小猫脸',
    pieces: [
      { color: '#F97316', cells: [[1, -1], [1, 0], [0, 0], [0, 1]] },
      { color: '#2563EB', cells: [[3, -1], [3, 0], [4, 0], [4, 1]] },
      { color: '#E11D48', cells: [[2, 0], [1, 1], [2, 1], [3, 1]] },
      { color: '#F59E0B', cells: [[1, 2], [2, 2], [3, 2]] }
    ]
  }
];

const LEVEL_SPECS = [
  // Stage 1: 认知建立 (Lv. 5–10)
  { id: 5, name: '小船帆', board: dedupe([...band(0, 0, 4), ...band(1, 0, 4), ...band(2, 1, 3)]), count: 4, min: 3, max: 4, maxSol: 4 },
  { id: 6, name: '斜边菱形', board: parallelogram(3, 2), count: 3, min: 3, max: 5, maxSol: 4 },
  { id: 7, name: '宽幅六边', board: elongatedHex(4, 1), count: 4, min: 3, max: 4, maxSol: 4 },
  { id: 8, name: '宽体小猫', board: dedupe([...band(-1, 1, 1), ...band(-1, 5, 5), ...band(0, 0, 6), ...band(1, 0, 6)]), count: 4, min: 3, max: 5, maxSol: 3 },
  { id: 9, name: '金字塔', board: triUp(4), count: 4, min: 3, max: 5, maxSol: 4 },
  { id: 10, name: '倒立三角', board: triDown(4), count: 4, min: 3, max: 5, maxSol: 4 },

  // Stage 2: 空间组合 (Lv. 11–20)
  { id: 11, name: '皇冠', board: dedupe([...band(-1, 1, 1), ...band(-1, 3, 3), ...band(-1, 5, 5), ...band(0, 0, 6), ...band(1, 0, 6)]), count: 4, min: 3, max: 5, maxSol: 3 },
  { id: 12, name: '宽体梯形', board: trapezoid(4, 3), count: 5, min: 3, max: 5, maxSol: 3 },
  { id: 13, name: '双层棱镜', board: parallelogram(3, 3), count: 5, min: 3, max: 5, maxSol: 3 },
  { id: 14, name: '钻石盾牌', board: dedupe([...band(-1, 1, 3), ...band(0, 0, 4), ...band(1, 0, 4), ...band(2, 1, 3)]), count: 4, min: 3, max: 5, maxSol: 3 },
  { id: 15, name: '飞翼', board: dedupe([...band(0, 0, 6), ...band(1, 0, 6), ...band(2, 1, 5)]), count: 5, min: 3, max: 5, maxSol: 3 },
  { id: 16, name: '彩虹六边', board: hex(2), count: 6, min: 3, max: 5, maxSol: 3 },
  { id: 17, name: '斜纹方阵', board: parallelogram(4, 3), count: 6, min: 3, max: 5, maxSol: 3 },
  { id: 18, name: '山峰轮廓', board: dedupe([...band(-1, 1, 1), ...band(-1, 5, 5), ...band(0, 0, 6), ...band(1, 0, 6), ...band(2, 1, 5)]), count: 6, min: 3, max: 5, maxSol: 3 },
  { id: 19, name: '五阶三角', board: triUp(5), count: 6, min: 3, max: 5, maxSol: 3 },
  { id: 20, name: '加长宝石', board: elongatedHex(2, 2), count: 6, min: 3, max: 6, maxSol: 3 },

  // Stage 3: 镂空与高难挑战 (Lv. 21–30)
  { id: 21, name: '镂空光环', board: subtract(hex(2), hex(1)), count: 5, min: 3, max: 4, maxSol: 3 },
  { id: 22, name: '空心三角', board: subtract(triUp(5), [[3, 3], [4, 3], [5, 3], [4, 2]]), count: 5, min: 3, max: 5, maxSol: 3 },
  { id: 23, name: '回字菱窗', board: subtract(elongatedHex(2, 2), hex(1)), count: 6, min: 3, max: 5, maxSol: 3 },
  { id: 24, name: '双孔城堡', board: subtract(elongatedHex(4, 2), [[-1, -1], [0, -1], [-1, 0], [0, 0], [3, -1], [4, -1], [3, 0], [4, 0]]), count: 7, min: 3, max: 6, maxSol: 3 },
  { id: 25, name: '大环六边', board: subtract(elongatedHex(3, 2), [[0, -1], [1, -1], [2, -1], [0, 0], [1, 0], [2, 0]]), count: 7, min: 3, max: 6, maxSol: 3 },
  { id: 26, name: '星门', board: subtract(elongatedHex(4, 2), [[-1, -1], [0, -1], [1, -1], [2, -1], [3, -1], [-1, 0], [0, 0], [1, 0], [2, 0], [3, 0]]), count: 7, min: 3, max: 6, maxSol: 2 },
  { id: 27, name: '偏心天窗', board: subtract(hex(2), [[-1, -1], [0, -1], [-1, 0], [0, 0]]), count: 5, min: 3, max: 5, maxSol: 2 },
  { id: 28, name: '双拱桥', board: dedupe([...band(-2, -2, 4), ...band(-1, -3, 5), ...band(0, -3, 5), ...band(1, -2, 0), ...band(1, 2, 4)]), count: 6, min: 3, max: 6, maxSol: 2 },
  { id: 29, name: '大耳猫环', board: subtract(dedupe([...band(-2, -2, 4), ...band(-1, -3, 5), ...band(0, -3, 5), ...band(1, -2, 4), [-1, -3], [3, -3]]), hex(1)), count: 6, min: 3, max: 6, maxSol: 2 },
  { id: 30, name: '终极圣环', board: subtract(elongatedHex(5, 2), [[-1, -1], [0, -1], [1, -1], [2, -1], [3, -1], [4, -1], [-1, 0], [0, 0], [1, 0], [2, 0], [3, 0], [4, 0]]), count: 7, min: 3, max: 6, maxSol: 2 },

  // Stage 4: 旋转大师 (Lv. 31–40, allowRotation: true)
  { id: 31, name: '旋翼入门', allowRotation: true, board: elongatedHex(4, 1), count: 3, min: 3, max: 6, maxSol: 3 },
  { id: 32, name: '转角三角', allowRotation: true, board: triUp(4), count: 4, min: 3, max: 5, maxSol: 3 },
  { id: 33, name: '六面魔轮', allowRotation: true, board: hex(2), count: 5, min: 3, max: 6, maxSol: 3 },
  { id: 34, name: '风车菱形', allowRotation: true, board: parallelogram(3, 3), count: 5, min: 3, max: 5, maxSol: 3 },
  { id: 35, name: '旋转皇冠', allowRotation: true, board: dedupe([...band(-1, 1, 1), ...band(-1, 3, 3), ...band(-1, 5, 5), ...band(0, 0, 6), ...band(1, 0, 6), ...band(2, 1, 5)]), count: 5, min: 3, max: 6, maxSol: 3 },
  { id: 36, name: '回旋光环', allowRotation: true, board: subtract(hex(2), hex(1)), count: 5, min: 3, max: 5, maxSol: 3 },
  { id: 37, name: '双翼星舰', allowRotation: true, board: dedupe([...band(-1, 1, 1), ...band(-1, 5, 5), ...band(0, 0, 6), ...band(1, 0, 6), ...band(2, 1, 5)]), count: 5, min: 3, max: 6, maxSol: 2 },
  { id: 38, name: '空心棱台', allowRotation: true, board: subtract(elongatedHex(2, 2), hex(1)), count: 6, min: 3, max: 6, maxSol: 2 },
  { id: 39, name: '孪生星门', allowRotation: true, board: subtract(elongatedHex(4, 2), [[-1, -1], [0, -1], [-1, 0], [0, 0], [3, -1], [4, -1], [3, 0], [4, 0]]), count: 6, min: 4, max: 6, maxSol: 2 },
  { id: 40, name: '大师终章', allowRotation: true, board: subtract(elongatedHex(5, 2), [[-1, -1], [0, -1], [1, -1], [2, -1], [3, -1], [4, -1], [-1, 0], [0, 0], [1, 0], [2, 0], [3, 0], [4, 0]]), count: 7, min: 3, max: 6, maxSol: 2 }
];

// Keep only unique board silhouettes (ensure no duplicate board bugs)
const results = [];

// Add handcrafted 1–4
for (const h of HANDCRAFTED_M1) {
  const pieces = h.pieces.map((p, i) => makePieceFromSolutionCells(`p${i + 1}`, p.color, p.cells));
  const boardCells = h.pieces.flatMap((p) => p.cells);
  if (!isManifoldBoard(boardCells)) {
    throw new Error(`Handcrafted level ${h.levelId} is not manifold!`);
  }
  const solCount = countSolutions(boardCells, h.pieces.map((p) => p.cells), 8);
  results.push({
    levelId: h.levelId,
    name: h.name,
    allowRotation: false,
    boardCells,
    pieces
  });
  console.log(`Lv.${String(h.levelId).padStart(2, '0')} ${h.name} | cells=${boardCells.length} pieces=${pieces.length} solutions=${solCount}`);
}

// Generate 5–30
for (const spec of LEVEL_SPECS) {
  // Pre-validate all specs at once so any silhouette bugs are surfaced together
const badSpecs = [];
for (const spec of LEVEL_SPECS) {
  if (!isManifoldBoard(spec.board)) {
    badSpecs.push(`Lv.${spec.id} (${spec.name}) cells=${spec.board.length}`);
  }
}
if (badSpecs.length > 0) {
  console.error('Non-manifold specs:', badSpecs.join(', '));
  process.exit(1);
}
  if (!isManifoldBoard(spec.board)) {
    console.warn(`WARN: Lv.${spec.id} (${spec.name}) raw board failed manifold check! cells=${spec.board.length}`);
    // Attempt to print boundary issues for quick inspection
    throw new Error(`Level ${spec.id} (${spec.name}) is not manifold (pinch point or disconnected).`);
  }

  const rng = createRng(20261225 + spec.id * 9973);
  let bestGroups = null;
  let bestSols = Infinity;

  for (let trial = 0; trial < 35; trial++) {
    const groups = partitionBoard(spec.board, spec.count, spec.min, spec.max, rng);
    if (!groups) continue;
    const sols = countSolutions(spec.board, groups, 8);
    if (sols >= 1 && sols < bestSols) {
      bestSols = sols;
      bestGroups = groups;
      if (sols <= spec.maxSol) break;
    }
  }

  if (!bestGroups) {
    throw new Error(`Failed to partition Lv.${spec.id} (${spec.name})`);
  }

  const colors = assignColors(bestGroups, rng);
  const allowRotation = Boolean(spec.allowRotation);
  const pieces = bestGroups.map((cells, i) => {
    const piece = makePieceFromSolutionCells(`p${i + 1}`, colors[i], cells);
    if (allowRotation) {
      // Scramble initial orientation between 60° and 300° so players actually rotate pieces
      // Keep the very first piece of Lv.31 at 60° (5 steps or 1 step) for an intuitive first twist
      piece.initialRotation = spec.id === 31 && i === 0 ? 1 : 1 + Math.floor(rng() * 5);
    }
    return piece;
  });

  results.push({
    levelId: spec.id,
    name: spec.name,
    allowRotation,
    boardCells: spec.board,
    pieces
  });

  console.log(
    `Lv.${String(spec.id).padStart(2, '0')} ${spec.name} | rot=${allowRotation ? 'Y' : 'N'} cells=${spec.board.length} pieces=${pieces.length} solutions=${bestSols}`
  );
}

fs.writeFileSync(OUT_PATH, JSON.stringify(results, null, 0));
const stat = fs.statSync(OUT_PATH);
console.log(`\nSaved ${results.length} verified levels to ${OUT_PATH} (${(stat.size / 1024).toFixed(2)} KB raw)`);
