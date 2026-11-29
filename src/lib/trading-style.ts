import { TradingStyle, TradingStyleConfig } from './types';

export const TRADING_STYLE_CONFIGS: Record<TradingStyle, TradingStyleConfig> = {
  scalping: {
    style: 'scalping',
    label: 'スキャルピング',
    timeframes: ['5m', '15m', '1h'],
    weights: { '1m': 0, '5m': 1, '15m': 2, '1h': 4, '4h': 0, '1d': 0 },
    roles: {
      environment: '1h',
      setup: '15m',
      trigger: '5m',
      execution: '5m',
    },
    maxHoldingMs: 1 * 60 * 60 * 1000, // 1時間
    entryMinAtrMul: 0.2,  // 引きつけ最小: ATR×0.2
    entryMaxAtrMul: 1.0,  // 引きつけ最大: ATR×1.0（短期足は近めに）
    slMinPercent: 0.003,  // SL最低幅: 0.3%
  },
  day_trade: {
    style: 'day_trade',
    label: 'デイトレード',
    timeframes: ['5m', '15m', '1h', '4h'],
    weights: { '1m': 0, '5m': 1, '15m': 1.5, '1h': 2, '4h': 4, '1d': 0 },
    roles: {
      environment: '4h',
      setup: '1h',
      trigger: '15m',
      execution: '5m',
    },
    maxHoldingMs: 8 * 60 * 60 * 1000, // 8時間
    entryMinAtrMul: 0.3,
    entryMaxAtrMul: 1.5,
    slMinPercent: 0.005,  // 0.5%
  },
  swing: {
    style: 'swing',
    label: 'スイング',
    timeframes: ['15m', '1h', '4h', '1d'],
    weights: { '1m': 0, '5m': 0, '15m': 1.5, '1h': 2, '4h': 3, '1d': 4 },
    roles: {
      environment: '1d',
      setup: '4h',
      trigger: '1h',
      execution: '15m',
    },
    maxHoldingMs: 3 * 24 * 60 * 60 * 1000, // 3日
    entryMinAtrMul: 0.5,
    entryMaxAtrMul: 3.0,
    slMinPercent: 0.010,  // 1.0%
  },
};
