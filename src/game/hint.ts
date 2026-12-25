import { cellKey, normalizeRotation, rotateCellsCW60, translateCells } from '../core/triGrid';
import type { CellCoord, LevelDef } from '../core/types';

export interface HintPlan {
  pieceId: string;
  targetAnchor: CellCoord;
  targetRotationSteps: number;
  /** Pieces that currently occupy any cell needed by the hinted piece (must be cleared to tray). */
  blockingPieceIds: string[];
  /** Whether the hinted piece itself is currently placed in the wrong spot. */
  shouldReturnHintedPiece: boolean;
}

export interface PieceRuntimePlacement {
  anchor: CellCoord | null;
  rotationSteps: number;
}

/**
 * Conflict-free Hint planner (supports both pure translation and 60° rotation levels):
 * 1. Prefers an unplaced/misplaced piece whose solution cells are currently free.
 * 2. If every remaining piece's solution area is partially occupied by another misplaced piece,
 *    returns those blocking piece IDs so the engine cleanly pops them back to the tray first.
 */
export function computeHintPlan(
  level: LevelDef,
  placements: ReadonlyMap<string, PieceRuntimePlacement>
): HintPlan | null {
  // Map occupied cells -> pieceId
  const occupiedBy = new Map<string, string>();
  for (const p of level.pieces) {
    const state = placements.get(p.id);
    if (!state?.anchor) continue;
    const rotCells = rotateCellsCW60(p.cells, state.rotationSteps);
    for (const [c, r] of translateCells(rotCells, state.anchor[0], state.anchor[1])) {
      occupiedBy.set(cellKey(c, r), p.id);
    }
  }

  let bestPlan: HintPlan | null = null;

  for (const p of level.pieces) {
    const state = placements.get(p.id);
    const current = state?.anchor ?? null;
    const currentRot = normalizeRotation(state?.rotationSteps ?? 0);
    const sol = p.solution.anchor;
    const solRot = normalizeRotation(p.solution.rotationSteps ?? 0);
    const alreadySolved =
      current !== null && current[0] === sol[0] && current[1] === sol[1] && currentRot === solRot;
    if (alreadySolved) continue;

    const solCells = rotateCellsCW60(p.cells, solRot);
    const blockers = new Set<string>();
    for (const [c, r] of translateCells(solCells, sol[0], sol[1])) {
      const owner = occupiedBy.get(cellKey(c, r));
      if (owner && owner !== p.id) {
        blockers.add(owner);
      }
    }

    const plan: HintPlan = {
      pieceId: p.id,
      targetAnchor: sol,
      targetRotationSteps: solRot,
      blockingPieceIds: Array.from(blockers),
      shouldReturnHintedPiece: current !== null
    };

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
