import type { LevelDef, PiecePlacementSnapshot } from '../core/types';
import type { PolyTriEngine, QualityMode, WinStats } from '../game/engine';
import { computeDailyStreak, getTodayDateKey } from '../levels/daily';
import type { SokobanLevelDef, SokobanSnapshot } from '../sokoban/types';

export type GameMode = 'puzzle' | 'sokoban';

export interface ModeProgress {
  currentLevelId: number;
  clearedLevelIds: number[];
  dailyClearedDates: string[];
  snapshot?: {
    levelId: number;
    placements: PiecePlacementSnapshot[];
  };
}

export interface SokobanProgress {
  currentLevelId: number;
  clearedLevelIds: number[];
  dailyClearedDates: string[];
  snapshot?: {
    levelId: number;
    data: SokobanSnapshot;
  };
}

export interface ProgressState {
  lastMode: GameMode;
  currentLevelId: number;
  clearedLevelIds: number[];
  dailyClearedDates: string[];
  sokoban: SokobanProgress;
  unlockAll: boolean;
  soundEnabled: boolean;
  hapticEnabled: boolean;
  qualityMode: QualityMode;
  snapshot?: {
    levelId: number;
    placements: PiecePlacementSnapshot[];
  };
}

const STORAGE_KEY = 'polytri_progress_v1';
const GOD_CODES = new Set(['0729', '9527']);

/**
 * Unlock rule (shared across both modes):
 * - If god code activated (`unlockAll`): all levels unlocked.
 * - Lv. 1–10: Always unlocked from the start.
 * - Lv. 11+: Completing level N-1 unlocks level N.
 */
export function isLevelUnlocked(levelId: number, clearedLevelIds: readonly number[], unlockAll = false): boolean {
  if (unlockAll || levelId <= 10) return true;
  return clearedLevelIds.includes(levelId - 1);
}

export function isValidGodCode(code: string): boolean {
  return GOD_CODES.has(code.trim());
}

function defaultSokobanProgress(): SokobanProgress {
  return {
    currentLevelId: 1,
    clearedLevelIds: [],
    dailyClearedDates: []
  };
}

export function loadProgress(): ProgressState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ProgressState>;
      const soko = parsed.sokoban;
      return {
        lastMode: parsed.lastMode === 'sokoban' ? 'sokoban' : 'puzzle',
        currentLevelId: typeof parsed.currentLevelId === 'number' ? parsed.currentLevelId : 1,
        clearedLevelIds: Array.isArray(parsed.clearedLevelIds) ? parsed.clearedLevelIds : [],
        dailyClearedDates: Array.isArray(parsed.dailyClearedDates) ? parsed.dailyClearedDates : [],
        sokoban: soko
          ? {
              currentLevelId: typeof soko.currentLevelId === 'number' ? soko.currentLevelId : 1,
              clearedLevelIds: Array.isArray(soko.clearedLevelIds) ? soko.clearedLevelIds : [],
              dailyClearedDates: Array.isArray(soko.dailyClearedDates) ? soko.dailyClearedDates : [],
              snapshot: soko.snapshot
            }
          : defaultSokobanProgress(),
        unlockAll: Boolean(parsed.unlockAll),
        soundEnabled: parsed.soundEnabled !== false,
        hapticEnabled: parsed.hapticEnabled !== false,
        qualityMode: parsed.qualityMode === 'eco' ? 'eco' : 'standard',
        snapshot: parsed.snapshot && Array.isArray(parsed.snapshot.placements) ? parsed.snapshot : undefined
      };
    }
  } catch {
    // Ignore storage read errors
  }
  return {
    lastMode: 'puzzle',
    currentLevelId: 1,
    clearedLevelIds: [],
    dailyClearedDates: [],
    sokoban: defaultSokobanProgress(),
    unlockAll: false,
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

export interface HudActions {
  onSwitchMode: (mode: GameMode) => void;
  onSelectPuzzleLevel: (levelId: number) => void;
  onSelectSokobanLevel: (levelId: number) => void;
  onStartDaily: (mode: GameMode) => void;
  onReset: () => void;
  onUndo: () => void;
  onHint: () => boolean;
  onGrantHints: (count: number) => void;
  onQualityChange: (mode: QualityMode) => void;
}

export class HudController {
  private readonly app = document.getElementById('app')!;
  private readonly levelNum = document.getElementById('hud-level-num')!;
  private readonly levelName = document.getElementById('hud-level-name')!;
  private readonly filledEl = document.getElementById('hud-filled')!;
  private readonly totalEl = document.getElementById('hud-total')!;
  private readonly rotatePill = document.getElementById('hud-rotate-pill')!;
  private readonly modeTipPill = document.getElementById('hud-mode-tip')!;
  private readonly toastEl = document.getElementById('toast')!;
  private readonly hintCountEl = document.getElementById('hud-hint-count')!;
  private readonly btnUndo = document.getElementById('btn-undo') as HTMLButtonElement;
  private readonly btnHint = document.getElementById('btn-hint') as HTMLButtonElement;
  private readonly btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
  private readonly btnLevels = document.getElementById('btn-levels') as HTMLButtonElement;
  private readonly btnModeSwitch = document.getElementById('btn-mode-switch')!;
  private readonly iconModeSokoban = document.getElementById('icon-mode-sokoban')!;
  private readonly iconModePuzzle = document.getElementById('icon-mode-puzzle')!;
  private readonly btnDaily = document.getElementById('btn-daily') as HTMLButtonElement;
  private readonly dailyDot = document.getElementById('daily-dot')!;
  private readonly btnSettings = document.getElementById('btn-settings') as HTMLButtonElement;
  private readonly drawer = document.getElementById('level-drawer')!;
  private readonly drawerSummary = document.getElementById('drawer-summary')!;
  private readonly tabPuzzle = document.getElementById('tab-mode-puzzle')!;
  private readonly tabSokoban = document.getElementById('tab-mode-sokoban')!;
  private readonly drawerDailyCard = document.getElementById('drawer-daily-card')!;
  private readonly dailyCardTitle = document.getElementById('daily-card-title')!;
  private readonly dailyCardSub = document.getElementById('daily-card-sub')!;
  private readonly dailyCardCta = document.getElementById('daily-card-cta')!;
  private readonly levelSections = document.getElementById('level-sections')!;
  private readonly btnCloseDrawer = document.getElementById('btn-close-drawer')!;
  private readonly settingsModal = document.getElementById('settings-modal')!;
  private readonly btnCloseSettings = document.getElementById('btn-close-settings')!;
  private readonly toggleSound = document.getElementById('toggle-sound')!;
  private readonly toggleHaptic = document.getElementById('toggle-haptic')!;
  private readonly qualityStandard = document.getElementById('quality-standard')!;
  private readonly qualityEco = document.getElementById('quality-eco')!;
  private readonly godStatus = document.getElementById('god-status')!;
  private readonly godInputRow = document.getElementById('god-input-row')!;
  private readonly inputGodCode = document.getElementById('input-god-code') as HTMLInputElement;
  private readonly btnGodSubmit = document.getElementById('btn-god-submit')!;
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
  private toastTimer: number | null = null;
  private isCurrentDaily = false;
  private activeMode: GameMode = 'puzzle';
  private drawerMode: GameMode = 'puzzle';

  constructor(
    private readonly puzzleLevels: readonly LevelDef[],
    private readonly sokobanLevels: readonly SokobanLevelDef[],
    private readonly puzzleEngine: PolyTriEngine,
    private readonly progress: ProgressState,
    private readonly actions: HudActions
  ) {
    this.activeMode = progress.lastMode;
    this.drawerMode = progress.lastMode;
    this.syncSettingsUI();
    this.syncModeIcon();
    this.syncDailyUI();

    this.btnReset.addEventListener('click', () => {
      this.hideWinModal();
      this.actions.onReset();
    });
    this.btnUndo.addEventListener('click', () => this.actions.onUndo());
    this.btnHint.addEventListener('click', () => {
      const ok = this.actions.onHint();
      if (!ok) this.hintRefillModal.classList.remove('hidden');
    });

    this.btnCloseRefill.addEventListener('click', () => this.hintRefillModal.classList.add('hidden'));
    this.hintRefillModal.addEventListener('click', (e) => {
      if (e.target === this.hintRefillModal) this.hintRefillModal.classList.add('hidden');
    });
    this.btnGrantHints.addEventListener('click', () => {
      this.hintRefillModal.classList.add('hidden');
      this.actions.onGrantHints(2);
      this.actions.onHint();
    });

    this.btnReloadPage.addEventListener('click', () => window.location.reload());

    this.btnModeSwitch.addEventListener('click', () => {
      const next: GameMode = this.activeMode === 'puzzle' ? 'sokoban' : 'puzzle';
      this.actions.onSwitchMode(next);
      this.showToast(next === 'sokoban' ? '已切换至 · 积木推箱' : '已切换至 · 三角拼图');
    });

    this.tabPuzzle.addEventListener('click', () => {
      this.drawerMode = 'puzzle';
      this.syncDrawerTabs();
      this.renderLevelSections();
    });
    this.tabSokoban.addEventListener('click', () => {
      this.drawerMode = 'sokoban';
      this.syncDrawerTabs();
      this.renderLevelSections();
    });

    this.btnLevels.addEventListener('click', () => this.openDrawer());
    this.btnDaily.addEventListener('click', () => {
      this.hideWinModal();
      this.actions.onStartDaily(this.activeMode);
    });
    this.drawerDailyCard.addEventListener('click', () => {
      this.closeDrawer();
      this.actions.onStartDaily(this.drawerMode);
    });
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
      const enabled = this.puzzleEngine.toggleSound();
      this.progress.soundEnabled = enabled;
      saveProgress(this.progress);
      this.syncSettingsUI();
    });
    this.toggleHaptic.addEventListener('click', () => {
      const next = !this.progress.hapticEnabled;
      this.progress.hapticEnabled = next;
      this.puzzleEngine.audio.setHapticEnabled(next);
      if (next) this.puzzleEngine.audio.vibrate(15);
      saveProgress(this.progress);
      this.syncSettingsUI();
    });
    this.qualityStandard.addEventListener('click', () => {
      this.progress.qualityMode = 'standard';
      this.actions.onQualityChange('standard');
      saveProgress(this.progress);
      this.syncSettingsUI();
    });
    this.qualityEco.addEventListener('click', () => {
      this.progress.qualityMode = 'eco';
      this.actions.onQualityChange('eco');
      saveProgress(this.progress);
      this.syncSettingsUI();
    });

    const submitGodCode = () => {
      const code = this.inputGodCode.value.trim();
      if (!code) return;
      if (isValidGodCode(code)) {
        this.progress.unlockAll = true;
        saveProgress(this.progress);
        this.inputGodCode.value = '';
        this.inputGodCode.blur();
        this.syncSettingsUI();
        this.renderLevelSections();
        this.puzzleEngine.audio.playHint();
        this.showToast('口令生效！双模式全部 80 关已解锁');
      } else {
        this.inputGodCode.value = '';
        this.showToast('口令无效');
      }
    };
    this.btnGodSubmit.addEventListener('click', submitGodCode);
    this.inputGodCode.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitGodCode();
      }
    });

    this.btnReplay.addEventListener('click', () => {
      this.hideWinModal();
      this.actions.onReset();
    });
    this.btnNext.addEventListener('click', () => {
      this.hideWinModal();
      if (this.activeMode === 'sokoban') {
        if (this.isCurrentDaily) {
          this.actions.onSelectSokobanLevel(this.progress.sokoban.currentLevelId);
        } else {
          const idx = this.sokobanLevels.findIndex((l) => l.levelId === this.progress.sokoban.currentLevelId);
          const next = this.sokobanLevels[(idx + 1) % this.sokobanLevels.length];
          this.actions.onSelectSokobanLevel(next.levelId);
        }
        return;
      }
      if (this.isCurrentDaily) {
        this.actions.onSelectPuzzleLevel(this.progress.currentLevelId);
      } else {
        const idx = this.puzzleLevels.findIndex((l) => l.levelId === this.progress.currentLevelId);
        const next = this.puzzleLevels[(idx + 1) % this.puzzleLevels.length];
        this.actions.onSelectPuzzleLevel(next.levelId);
      }
    });
  }

  public setActiveMode(mode: GameMode): void {
    this.activeMode = mode;
    this.drawerMode = mode;
    this.syncModeIcon();
    this.syncDailyUI();
    if (mode === 'sokoban') this.stopGuide();
  }

  private syncModeIcon(): void {
    // Show the icon of the OTHER mode you can tap to switch into
    this.iconModeSokoban.classList.toggle('hidden', this.activeMode === 'sokoban');
    this.iconModePuzzle.classList.toggle('hidden', this.activeMode === 'puzzle');
  }

  private syncDrawerTabs(): void {
    this.tabPuzzle.classList.toggle('is-active', this.drawerMode === 'puzzle');
    this.tabPuzzle.setAttribute('aria-selected', String(this.drawerMode === 'puzzle'));
    this.tabSokoban.classList.toggle('is-active', this.drawerMode === 'sokoban');
    this.tabSokoban.setAttribute('aria-selected', String(this.drawerMode === 'sokoban'));
    this.syncDailyCardForMode(this.drawerMode);
  }

  private syncSettingsUI(): void {
    this.toggleSound.classList.toggle('is-on', this.progress.soundEnabled);
    this.toggleSound.setAttribute('aria-checked', String(this.progress.soundEnabled));
    this.toggleHaptic.classList.toggle('is-on', this.progress.hapticEnabled);
    this.toggleHaptic.setAttribute('aria-checked', String(this.progress.hapticEnabled));
    this.qualityStandard.classList.toggle('is-active', this.progress.qualityMode === 'standard');
    this.qualityEco.classList.toggle('is-active', this.progress.qualityMode === 'eco');
    this.godStatus.classList.toggle('hidden', !this.progress.unlockAll);
    this.godInputRow.classList.toggle('hidden', this.progress.unlockAll);
  }

  private syncDailyCardForMode(mode: GameMode): void {
    const today = getTodayDateKey();
    const dates = mode === 'sokoban' ? this.progress.sokoban.dailyClearedDates : this.progress.dailyClearedDates;
    const clearedToday = dates.includes(today);
    const streak = computeDailyStreak(dates, today);
    const label = mode === 'sokoban' ? '推箱限定' : '拼图限定';
    this.dailyCardTitle.textContent = `${today.slice(5).replace('-', '.')} ${label}`;
    this.dailyCardSub.textContent = clearedToday
      ? `今日已完成 · 连胜 ${streak} 天`
      : streak > 0
        ? `当前连胜 ${streak} 天，快来延续！`
        : '每天一关 · 不受主线解锁限制';
    this.dailyCardCta.textContent = clearedToday ? '再玩' : '挑战';
    this.dailyCardCta.classList.toggle('is-done', clearedToday);
  }

  public syncDailyUI(): void {
    const today = getTodayDateKey();
    const activeDates =
      this.activeMode === 'sokoban' ? this.progress.sokoban.dailyClearedDates : this.progress.dailyClearedDates;
    this.dailyDot.classList.toggle('hidden', activeDates.includes(today));
    this.syncDailyCardForMode(this.drawerMode);
  }

  public setPuzzleLevelInfo(level: LevelDef, totalCells: number): void {
    this.isCurrentDaily = Boolean(level.isDaily);
    this.levelNum.textContent = level.isDaily ? '每日拼图' : `Lv. ${String(level.levelId).padStart(2, '0')}`;
    this.levelName.textContent = level.name;
    this.totalEl.textContent = String(totalCells);
    this.rotatePill.classList.toggle('hidden', !level.allowRotation);
    this.modeTipPill.classList.add('hidden');
    this.hideWinModal();

    if (!level.isDaily && level.levelId === 1 && !this.guideDismissed && !this.progress.clearedLevelIds.includes(1)) {
      this.startGuide();
    } else {
      this.stopGuide();
    }
  }

  public setSokobanLevelInfo(level: SokobanLevelDef, totalGoals: number): void {
    this.isCurrentDaily = Boolean(level.isDaily);
    this.levelNum.textContent = level.isDaily ? '每日推箱' : `箱 ${String(level.levelId).padStart(2, '0')}`;
    this.levelName.textContent = level.name;
    this.totalEl.textContent = String(totalGoals);
    this.rotatePill.classList.add('hidden');
    this.modeTipPill.classList.remove('hidden');
    this.modeTipPill.classList.toggle('is-color', level.colorMatched);
    this.modeTipPill.textContent = level.colorMatched ? '彩盒推入同色槽' : '滑动或点空地走位';
    this.stopGuide();
    this.hideWinModal();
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

  public showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
    }, 1850);
  }

  public showWin(isDaily: boolean, levelId: number, dateKey: string | undefined, stats: WinStats): void {
    this.syncDailyUI();
    if (isDaily) {
      const dates =
        this.activeMode === 'sokoban' ? this.progress.sokoban.dailyClearedDates : this.progress.dailyClearedDates;
      const streak = computeDailyStreak(dates, dateKey);
      this.winTitle.textContent = `今日挑战完成 · 连胜 ${streak} 天`;
      this.btnNext.textContent = '返回主线';
    } else {
      const total = this.activeMode === 'sokoban' ? this.sokobanLevels.length : this.puzzleLevels.length;
      const prefix = this.activeMode === 'sokoban' ? '推箱' : 'Lv.';
      this.winTitle.textContent = `${prefix} ${String(levelId).padStart(2, '0')} 通关!`;
      this.btnNext.textContent = levelId < total ? '下一关' : '回到第 1 关';
    }
    this.winTime.textContent = `${stats.elapsedSec}s`;
    this.winMoves.textContent = `${stats.moves} 步`;
    this.winModal.classList.remove('hidden');
  }

  private hideWinModal(): void {
    this.winModal.classList.add('hidden');
  }

  private openDrawer(): void {
    this.drawerMode = this.activeMode;
    this.syncDrawerTabs();
    this.renderLevelSections();
    this.drawer.classList.remove('hidden');
  }

  private closeDrawer(): void {
    this.drawer.classList.add('hidden');
  }

  private renderLevelSections(): void {
    const isSoko = this.drawerMode === 'sokoban';
    const cleared = isSoko ? this.progress.sokoban.clearedLevelIds : this.progress.clearedLevelIds;
    const currentId = isSoko ? this.progress.sokoban.currentLevelId : this.progress.currentLevelId;
    const totalCount = isSoko ? this.sokobanLevels.length : this.puzzleLevels.length;
    const clearedCount = cleared.filter((id) => id >= 1 && id <= totalCount).length;

    this.drawerSummary.textContent = `${isSoko ? '推箱' : '拼图'} · 已通关 ${clearedCount} / ${totalCount}`;
    this.levelSections.innerHTML = '';

    const groups = isSoko
      ? [
          { title: '基础关 · 01–10', badge: '全部开放', items: this.sokobanLevels.filter((l) => l.levelId <= 10) },
          { title: '进阶关 · 11–20', badge: '逐关解锁', items: this.sokobanLevels.filter((l) => l.levelId >= 11 && l.levelId <= 20) },
          { title: '迷宫大师 · 21–30', badge: '逐关解锁', items: this.sokobanLevels.filter((l) => l.levelId >= 21 && l.levelId <= 30) },
          { title: '彩盒对位 · 31–40', badge: '同色归槽', items: this.sokobanLevels.filter((l) => l.levelId >= 31) }
        ]
      : [
          { title: '基础关 · 01–10', badge: '全部开放', items: this.puzzleLevels.filter((l) => l.levelId <= 10) },
          { title: '进阶关 · 11–20', badge: '逐关解锁', items: this.puzzleLevels.filter((l) => l.levelId >= 11 && l.levelId <= 20) },
          { title: '镂空进阶 · 21–30', badge: '逐关解锁', items: this.puzzleLevels.filter((l) => l.levelId >= 21 && l.levelId <= 30) },
          { title: '旋转大师 · 31–40', badge: '60° 旋转', items: this.puzzleLevels.filter((l) => l.levelId >= 31) }
        ];

    for (const grp of groups) {
      const section = document.createElement('div');
      const header = document.createElement('div');
      header.className = 'level-section-title';
      header.innerHTML = `<span>${grp.title}</span><span>${grp.badge}</span>`;
      const grid = document.createElement('div');
      grid.className = 'level-grid';

      for (const item of grp.items) {
        const unlocked = isLevelUnlocked(item.levelId, cleared, this.progress.unlockAll);
        const btn = document.createElement('button');
        btn.className = 'level-tile';
        if (!unlocked) {
          btn.classList.add('is-locked');
        } else if (!this.isCurrentDaily && this.activeMode === this.drawerMode && item.levelId === currentId) {
          btn.classList.add('is-current');
        } else if (cleared.includes(item.levelId)) {
          btn.classList.add('is-cleared');
        }

        if (isSoko) {
          const s = item as SokobanLevelDef;
          if (s.colorMatched) {
            const dot = document.createElement('span');
            dot.className = 'level-tile-tag';
            dot.style.background = '#e11d48';
            btn.appendChild(dot);
          }
        } else {
          const p = item as LevelDef;
          if (p.allowRotation) {
            const dot = document.createElement('span');
            dot.className = 'level-tile-tag';
            dot.style.background = '#7c3aed';
            btn.appendChild(dot);
          } else if (p.levelId >= 21) {
            const dot = document.createElement('span');
            dot.className = 'level-tile-tag';
            btn.appendChild(dot);
          }
        }

        const num = document.createElement('span');
        num.className = 'level-tile-num';
        num.textContent = String(item.levelId).padStart(2, '0');
        const sub = document.createElement('span');
        if (!unlocked) {
          sub.className = 'level-tile-lock';
          sub.textContent = '🔒';
        } else {
          sub.className = 'level-tile-sub';
          sub.textContent = isSoko
            ? `${(item as SokobanLevelDef).crates.length}箱`
            : `${(item as LevelDef).boardCells.length}格`;
        }

        btn.append(num, sub);
        btn.addEventListener('click', () => {
          if (!unlocked) {
            this.showToast(`完成第 ${item.levelId - 1} 关后解锁`);
            return;
          }
          this.closeDrawer();
          if (isSoko) this.actions.onSelectSokobanLevel(item.levelId);
          else this.actions.onSelectPuzzleLevel(item.levelId);
        });
        grid.appendChild(btn);
      }

      section.append(header, grid);
      this.levelSections.appendChild(section);
    }
  }

  private startGuide(): void {
    this.stopGuide();
    this.guideOverlay.classList.remove('hidden');
    const startMs = performance.now();

    const step = (now: number) => {
      if (this.guideDismissed || this.activeMode !== 'puzzle') return;
      const pts = this.puzzleEngine.getGuideScreenPoints();
      if (!pts) {
        this.guideOverlay.classList.add('hidden');
        return;
      }
      const cycle = ((now - startMs) % 2100) / 2100;
      let x = pts.from.x;
      let y = pts.from.y;
      let opacity = 0;

      if (cycle < 0.16) opacity = cycle / 0.16;
      else if (cycle < 0.72) {
        const ease = 1 - Math.pow(1 - (cycle - 0.16) / 0.56, 3);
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
