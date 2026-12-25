import rawLevels from './levels.json';
import type { SokobanLevelDef } from './types';

export const SOKOBAN_LEVELS: SokobanLevelDef[] = rawLevels as unknown as SokobanLevelDef[];
