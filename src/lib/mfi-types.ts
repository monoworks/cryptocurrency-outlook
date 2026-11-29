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
  readyAt?: number;
  candidateAt?: number;
  mtfStatus?: MtfStatus;
  entrySetup?: EntrySetup;
}

export interface MtfStatus {
  tf5m: TfCondition;
  tf1m: TfCondition;
}

export interface TfCondition {
  mfiTrending: boolean | null;
  priceStructure: boolean | null;
  mfiValue: number | null;
  description: string;
  met: boolean;
}

export interface EntrySetup {
  entryPrice: number;
  targetPrice: number;
  stopLoss: number;
  profitWidth: number;
  lossWidth: number;
  pr: number;
  prValid: boolean;
  quantity: number;
  estimatedProfit: number;
  estimatedLoss: number;
  isEntryFromQuote: boolean;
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
  stopLossWidth: number;
  prMinimum: number;
  positionAmount: number;
  maxHoldingHours: number;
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
  stopLossWidth: 750,
  prMinimum: 2.0,
  positionAmount: 5000,
  maxHoldingHours: 12,
};
