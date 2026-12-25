import { cellKey, translateCells } from '../core/triGrid';
import type { CellCoord, LevelDef } from '../core/types';

export interface HintPlan {
  pieceId: string;
  targetAnchor: CellCoord;
  /** Pieces that currently occupy any cell needed by the hinted piece (must be cleared to tray). */
  blockingPieceIds: string[];
  /** Whether the hinted piece itself is currently placed in the wrong spot. */
  shouldReturnHintedPiece: boolean;
}

/**
 * Conflict-free Hint planner (fixes the multi-solution overlap bug identified in PRD review):
 * 1. Prefers an unplaced/misplaced piece whose solution cells are currently free.
 * 2. If every remaining piece's solution area is partially occupied by another misplaced piece,
 *    returns those blocking piece IDs so the engine cleanly pops them back to the tray first.
 */
export function computeHintPlan(
  level: LevelDef,
  placements: ReadonlyMap<string, CellCoord | null>
): HintPlan | null {
  // Map occupied cells -> pieceId
  const occupiedBy = new Map<string, string>();
  for (const p of level.pieces) {
    const anchor = placements.get(p.id);
    if (!anchor) continue;
    for (const [c, r] of translateCells(p.cells, anchor[0], anchor[1])) {
      occupiedBy.set(cellKey(c, r), p.id);
    }
  }

  let bestPlan: HintPlan | null = null;

  for (const p of level.pieces) {
    const current = placements.get(p.id) ?? null;
    const sol = p.solution.anchor;
    const alreadySolved = current !== null && current[0] === sol[0] && current[1] === sol[1];
    if (alreadySolved) continue;

    const blockers = new Set<string>();
    for (const [c, r] of translateCells(p.cells, sol[0], sol[1])) {
      const owner = occupiedBy.get(cellKey(c, r));
      if (owner && owner !== p.id) {
        blockers.add(owner);
      }
    }

    const plan: HintPlan = {
      pieceId: p.id,
      targetAnchor: sol,
      blockingPieceIds: Array.from(blockers),
      shouldReturnHintedPiece: current !== null
    };

    // Prioritize a zero-blocker hint immediately
    if (blockers.size === 0 && !plan.shouldReturnHintedPiece) {
      return plan;
    }

    if (
      !bestPlan ||
      plan.blockingPieceIds.length < bestPlan.blockingPieceIds.length ||
      (plan.blockingPieceIds.length === bestPlan.blockingPieceIds.length &&
        !plan.shouldReturnHintedPiece &&
        bestPlan.shouldReturnHintedPiece)
    ) {
      bestPlan = plan;
    }
  }

  return bestPlan;
}
