import { validateLevel } from '../core/triGrid';
import type { LevelDef } from '../core/types';
import rawLevels from './levels.json';

export const LEVELS: LevelDef[] = rawLevels as unknown as LevelDef[];

// Dev-time sanity check: surface any invalid level immediately
if (import.meta.env?.DEV) {
  for (const level of LEVELS) {
    const res = validateLevel(level);
    if (!res.valid) {
      console.error(`[Level ${level.levelId} validation failed]`, res.errors);
    }
  }
}
