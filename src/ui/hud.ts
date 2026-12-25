import type { LevelDef, PiecePlacementSnapshot } from '../core/types';
import type { PolyTriEngine, QualityMode } from '../game/engine';

export interface ProgressState {
  currentLevelId: number;
  clearedLevelIds: number[];
  soundEnabled: boolean;
  hapticEnabled: boolean;
  qualityMode: QualityMode;
  snapshot?: {
    levelId: number;
    placements: PiecePlacementSnapshot[];
  };
}

const STORAGE_KEY = 'polytri_progress_v1';

export function loadProgress(): ProgressState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ProgressState>;
      return {
        currentLevelId: typeof parsed.currentLevelId === 'number' ? parsed.currentLevelId : 1,
        clearedLevelIds: Array.isArray(parsed.clearedLevelIds) ? parsed.clearedLevelIds : [],
        soundEnabled: parsed.soundEnabled !== false,
        hapticEnabled: parsed.hapticEnabled !== false,
        qualityMode: parsed.qualityMode === 'eco' ? 'eco' : 'standard',
        snapshot: parsed.snapshot && Array.isArray(parsed.snapshot.placements) ? parsed.snapshot : undefined
      };
    }
  } catch {
    // Ignore storage read errors in private mode
  }
  return {
    currentLevelId: 1,
    clearedLevelIds: [],
    soundEnabled: true,
    hapticEnabled: true,
    qualityMode: 'standard'
  };
}

export function saveProgress(state: ProgressState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export class HudController {
  private readonly app = document.getElementById('app')!;
  private readonly levelNum = document.getElementById('hud-level-num')!;
  private readonly levelName = document.getElementById('hud-level-name')!;
  private readonly filledEl = document.getElementById('hud-filled')!;
  private readonly totalEl = document.getElementById('hud-total')!;
  private readonly hintCountEl = document.getElementById('hud-hint-count')!;
  private readonly btnUndo = document.getElementById('btn-undo') as HTMLButtonElement;
  private readonly btnHint = document.getElementById('btn-hint') as HTMLButtonElement;
  private readonly btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
  private readonly btnLevels = document.getElementById('btn-levels') as HTMLButtonElement;
  private readonly btnSettings = document.getElementById('btn-settings') as HTMLButtonElement;
  private readonly drawer = document.getElementById('level-drawer')!;
  private readonly drawerSummary = document.getElementById('drawer-summary')!;
  private readonly levelGrid = document.getElementById('level-grid')!;
  private readonly btnCloseDrawer = document.getElementById('btn-close-drawer')!;
  private readonly settingsModal = document.getElementById('settings-modal')!;
  private readonly btnCloseSettings = document.getElementById('btn-close-settings')!;
  private readonly toggleSound = document.getElementById('toggle-sound')!;
  private readonly toggleHaptic = document.getElementById('toggle-haptic')!;
  private readonly qualityStandard = document.getElementById('quality-standard')!;
  private readonly qualityEco = document.getElementById('quality-eco')!;
  private readonly winModal = document.getElementById('win-modal')!;
  private readonly hintRefillModal = document.getElementById('hint-refill-modal')!;
  private readonly btnCloseRefill = document.getElementById('btn-close-refill')!;
  private readonly btnGrantHints = document.getElementById('btn-grant-hints')!;
  private readonly webglLostOverlay = document.getElementById('webgl-lost-overlay')!;
  private readonly btnReloadPage = document.getElementById('btn-reload-page')!;
  private readonly winTitle = document.getElementById('win-title')!;
  private readonly winTime = document.getElementById('win-time')!;
  private readonly winMoves = document.getElementById('win-moves')!;
  private readonly btnReplay = document.getElementById('btn-replay')!;
  private readonly btnNext = document.getElementById('btn-next')!;
  private readonly guideOverlay = document.getElementById('guide-overlay')!;
  private readonly guideFinger = document.getElementById('guide-finger')!;

  private guideAnimId: number | null = null;
  private guideDismissed = false;

  constructor(
    private readonly levels: readonly LevelDef[],
    private readonly engine: PolyTriEngine,
    private readonly progress: ProgressState,
    private readonly onSelectLevel: (levelId: number) => void,
    private readonly onHintRefill?: () => void
  ) {
    this.syncSettingsUI();

    this.btnReset.addEventListener('click', () => {
      this.hideWinModal();
      this.engine.resetLevel();
    });
    this.btnUndo.addEventListener('click', () => this.engine.undo());
    this.btnHint.addEventListener('click', () => {
      const ok = this.engine.triggerHint();
      if (!ok) {
        this.hintRefillModal.classList.remove('hidden');
      }
    });

    this.btnCloseRefill.addEventListener('click', () => this.hintRefillModal.classList.add('hidden'));
    this.hintRefillModal.addEventListener('click', (e) => {
      if (e.target === this.hintRefillModal) this.hintRefillModal.classList.add('hidden');
    });
    this.btnGrantHints.addEventListener('click', () => {
      this.hintRefillModal.classList.add('hidden');
      this.engine.grantHints(2);
      this.onHintRefill?.();
      this.engine.triggerHint();
    });

    this.btnReloadPage.addEventListener('click', () => window.location.reload());

    this.btnLevels.addEventListener('click', () => this.openDrawer());
    this.btnCloseDrawer.addEventListener('click', () => this.closeDrawer());
    this.drawer.addEventListener('click', (e) => {
      if (e.target === this.drawer) this.closeDrawer();
    });

    this.btnSettings.addEventListener('click', () => this.settingsModal.classList.remove('hidden'));
    this.btnCloseSettings.addEventListener('click', () => this.settingsModal.classList.add('hidden'));
    this.settingsModal.addEventListener('click', (e) => {
      if (e.target === this.settingsModal) this.settingsModal.classList.add('hidden');
    });

    this.toggleSound.addEventListener('click', () => {
      const enabled = this.engine.toggleSound();
      this.progress.soundEnabled = enabled;
      saveProgress(this.progress);
      this.syncSettingsUI();
    });
    this.toggleHaptic.addEventListener('click', () => {
      const next = !this.progress.hapticEnabled;
      this.progress.hapticEnabled = next;
      this.engine.audio.setHapticEnabled(next);
      if (next) this.engine.audio.vibrate(15);
      saveProgress(this.progress);
      this.syncSettingsUI();
    });
    this.qualityStandard.addEventListener('click', () => {
      this.progress.qualityMode = 'standard';
      this.engine.setQualityMode('standard');
      saveProgress(this.progress);
      this.syncSettingsUI();
    });
    this.qualityEco.addEventListener('click', () => {
      this.progress.qualityMode = 'eco';
      this.engine.setQualityMode('eco');
      saveProgress(this.progress);
      this.syncSettingsUI();
    });

    this.btnReplay.addEventListener('click', () => {
      this.hideWinModal();
      this.engine.resetLevel();
    });
    this.btnNext.addEventListener('click', () => {
      this.hideWinModal();
      const idx = this.levels.findIndex((l) => l.levelId === this.progress.currentLevelId);
      const next = this.levels[(idx + 1) % this.levels.length];
      this.onSelectLevel(next.levelId);
    });
  }

  private syncSettingsUI(): void {
    this.toggleSound.classList.toggle('is-on', this.progress.soundEnabled);
    this.toggleSound.setAttribute('aria-checked', String(this.progress.soundEnabled));
    this.toggleHaptic.classList.toggle('is-on', this.progress.hapticEnabled);
    this.toggleHaptic.setAttribute('aria-checked', String(this.progress.hapticEnabled));
    this.qualityStandard.classList.toggle('is-active', this.progress.qualityMode === 'standard');
    this.qualityEco.classList.toggle('is-active', this.progress.qualityMode === 'eco');
  }

  public setLevelInfo(level: LevelDef, totalCells: number): void {
    this.levelNum.textContent = `Lv. ${String(level.levelId).padStart(2, '0')}`;
    this.levelName.textContent = level.name;
    this.totalEl.textContent = String(totalCells);
    this.hideWinModal();

    if (level.levelId === 1 && !this.guideDismissed && !this.progress.clearedLevelIds.includes(1)) {
      this.startGuide();
    } else {
      this.stopGuide();
    }
  }

  public setProgress(filled: number, total: number, undoCount: number): void {
    this.filledEl.textContent = String(filled);
    this.totalEl.textContent = String(total);
    this.btnUndo.disabled = undoCount === 0;
  }

  public setDragging(dragging: boolean): void {
    this.app.classList.toggle('is-dragging', dragging);
  }

  public setHintRemaining(remaining: number): void {
    this.hintCountEl.textContent = String(remaining);
    this.hintCountEl.style.background = remaining > 0 ? '#f59e0b' : '#64748b';
    this.btnHint.disabled = false;
  }

  public setWebGLLost(lost: boolean): void {
    this.webglLostOverlay.classList.toggle('hidden', !lost);
  }

  public updateSoundIcon(enabled: boolean): void {
    this.progress.soundEnabled = enabled;
    this.syncSettingsUI();
  }

  public dismissGuide(): void {
    this.guideDismissed = true;
    this.stopGuide();
  }

  public showWin(level: LevelDef, elapsedSec: number, moves: number): void {
    const idx = this.levels.findIndex((l) => l.levelId === level.levelId);
    const hasNext = idx >= 0 && idx < this.levels.length - 1;
    this.winTitle.textContent = `Lv. ${String(level.levelId).padStart(2, '0')} 通关!`;
    this.winTime.textContent = `${elapsedSec}s`;
    this.winMoves.textContent = `${moves} 步`;
    this.btnNext.textContent = hasNext ? '下一关' : '回到第 1 关';
    this.winModal.classList.remove('hidden');
  }

  private hideWinModal(): void {
    this.winModal.classList.add('hidden');
  }

  private openDrawer(): void {
    this.renderLevelGrid();
    this.drawer.classList.remove('hidden');
  }

  private closeDrawer(): void {
    this.drawer.classList.add('hidden');
  }

  private renderLevelGrid(): void {
    this.drawerSummary.textContent = `已通关 ${this.progress.clearedLevelIds.length} / ${this.levels.length}`;
    this.levelGrid.innerHTML = '';
    for (const lvl of this.levels) {
      const btn = document.createElement('button');
      btn.className = 'level-tile';
      if (lvl.levelId === this.progress.currentLevelId) {
        btn.classList.add('is-current');
      } else if (this.progress.clearedLevelIds.includes(lvl.levelId)) {
        btn.classList.add('is-cleared');
      }
      if (lvl.levelId >= 21) {
        const dot = document.createElement('span');
        dot.className = 'level-tile-tag';
        dot.title = '镂空进阶';
        btn.appendChild(dot);
      }
      const num = document.createElement('span');
      num.className = 'level-tile-num';
      num.textContent = String(lvl.levelId).padStart(2, '0');
      const sub = document.createElement('span');
      sub.className = 'level-tile-sub';
      sub.textContent = `${lvl.boardCells.length}格`;
      btn.append(num, sub);
      btn.addEventListener('click', () => {
        this.closeDrawer();
        this.onSelectLevel(lvl.levelId);
      });
      this.levelGrid.appendChild(btn);
    }
  }

  private startGuide(): void {
    this.stopGuide();
    this.guideOverlay.classList.remove('hidden');
    const startMs = performance.now();

    const step = (now: number) => {
      if (this.guideDismissed) return;
      const pts = this.engine.getGuideScreenPoints();
      if (!pts) {
        this.guideOverlay.classList.add('hidden');
        return;
      }
      const cycle = ((now - startMs) % 2100) / 2100;
      let x = pts.from.x;
      let y = pts.from.y;
      let opacity = 0;

      if (cycle < 0.16) {
        opacity = cycle / 0.16;
      } else if (cycle < 0.72) {
        const t = (cycle - 0.16) / 0.56;
        const ease = 1 - Math.pow(1 - t, 3);
        x = pts.from.x + (pts.to.x - pts.from.x) * ease;
        y = pts.from.y + (pts.to.y - pts.from.y) * ease;
        opacity = 1;
      } else if (cycle < 0.88) {
        x = pts.to.x;
        y = pts.to.y;
        opacity = 1 - (cycle - 0.72) / 0.16;
      }

      this.guideFinger.style.left = `${x}px`;
      this.guideFinger.style.top = `${y}px`;
      this.guideFinger.style.opacity = String(opacity);
      this.guideAnimId = requestAnimationFrame(step);
    };

    this.guideAnimId = requestAnimationFrame(step);
  }

  private stopGuide(): void {
    if (this.guideAnimId !== null) {
      cancelAnimationFrame(this.guideAnimId);
      this.guideAnimId = null;
    }
    this.guideOverlay.classList.add('hidden');
  }
}
