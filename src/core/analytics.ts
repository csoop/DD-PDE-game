export type AnalyticsEventName =
  | 'game_load_complete'
  | 'level_start'
  | 'level_complete'
  | 'level_abandon'
  | 'hint_refill_click';

export interface AnalyticsEvent {
  name: AnalyticsEventName;
  ts: number;
  props: Record<string, string | number | boolean>;
}

const STORAGE_KEY = 'polytri_analytics_v1';
const MAX_LOCAL_EVENTS = 50;

declare global {
  interface Window {
    POLYTRI_ANALYTICS_ENDPOINT?: string;
  }
}

/**
 * Lightweight pluggable analytics adapter covering all PRD funnel events.
 * Stores a bounded ring buffer locally, emits CustomEvent("polytri:analytics"),
 * and optionally beacons to window.POLYTRI_ANALYTICS_ENDPOINT when configured.
 */
export function trackEvent(
  name: AnalyticsEventName,
  props: Record<string, string | number | boolean> = {}
): void {
  const evt: AnalyticsEvent = { name, ts: Date.now(), props };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const list: AnalyticsEvent[] = raw ? (JSON.parse(raw) as AnalyticsEvent[]) : [];
    list.push(evt);
    if (list.length > MAX_LOCAL_EVENTS) {
      list.splice(0, list.length - MAX_LOCAL_EVENTS);
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota or private browsing errors
  }

  try {
    window.dispatchEvent(new CustomEvent('polytri:analytics', { detail: evt }));
  } catch {
    // Ignore event dispatch errors
  }

  const endpoint = window.POLYTRI_ANALYTICS_ENDPOINT;
  if (endpoint && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([JSON.stringify(evt)], { type: 'application/json' });
      navigator.sendBeacon(endpoint, blob);
    } catch {
      // Never break gameplay due to telemetry failure
    }
  }

  if (import.meta.env?.DEV) {
    console.debug(`[Analytics] ${name}`, props);
  }
}
