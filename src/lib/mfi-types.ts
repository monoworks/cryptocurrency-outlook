import { OHLCV } from './types';

// ===== MFI Surge Detection & State Machine Types =====

export type SurgeDirection = 'up' | 'down';
export type MfiState = 'WAIT' | 'WATCH_LONG' | 'WATCH_SHORT' | 'READY' | 'ENTRY_CANDIDATE' | 'INVALID' | 'EXPIRED';

export interface SurgeEvent {
  id: string;
  detectedAt: number;
  candleOpenTime: number;
  candleCloseTime: number;
  direction: SurgeDirection;
  surgeWidth: number;
  basePrice: number;
  isLargeScale: boolean;
  mfiAtDetection: number | null;
  candle: OHLCV;
  aux: SurgeAuxIndicators | null;
}

export interface SurgeAuxIndicators {
  surgeIntensity: number | null;
  initialRecovery: number | null;
  wickRatio: number | null;
  rvol: number | null;
  absorptionRef: number | null;
}

export interface MfiStateEntry {
  state: MfiState;
  surgeEvent: SurgeEvent | null;
  mfi15m: number | null;
  enteredAt: number;
  expiresAt: number | null;
  invalidReason?: string;
}

export interface MfiMonitorResult {
  currentState: MfiStateEntry;
  recentSurges: SurgeEvent[];
  mfiSeries: MfiSeriesPoint[];
  latestMfi: number | null;
  latestPrice: number;
  atr14: number | null;
  rvwap: number | null;
  eventLog: MfiEventLogEntry[];
  updatedAt: number;
  dataQuality: DataQualityInfo;
}

export interface MfiSeriesPoint {
  time: number;
  value: number;
}

export interface MfiEventLogEntry {
  id: string;
  timestamp: number;
  eventType: 'surge_detected' | 'state_change' | 'expired' | 'invalidated';
  surgeEventId?: string;
  fromState?: MfiState;
  toState?: MfiState;
  mfiValue?: number | null;
  price?: number;
  reason?: string;
  settings: MfiSettings;
}

export interface MfiSettings {
  surgeThreshold: number;
  largeScaleThreshold: number;
  mfiPeriod: number;
  mfiOverheatHigh: number;
  mfiOverheatLow: number;
  watchTimeoutMinutes: number;
  dedupeWindowMinutes: number;
}

export interface DataQualityInfo {
  totalCandles: number;
  requiredCandles: number;
  hasGaps: boolean;
  lastUpdateTime: number;
  isStale: boolean;
}

export const DEFAULT_MFI_SETTINGS: MfiSettings = {
  surgeThreshold: 500,
  largeScaleThreshold: 1000,
  mfiPeriod: 14,
  mfiOverheatHigh: 80,
  mfiOverheatLow: 20,
  watchTimeoutMinutes: 60,
  dedupeWindowMinutes: 60,
};
