import { OHLCV } from './types';
import { MtfStatus, TfCondition, EntrySetup, MfiSettings, DEFAULT_MFI_SETTINGS } from './mfi-types';
import { getLatestMfi } from './mfi-calculator';

/**
 * 5分足・1分足のマルチタイムフレーム分析
 *
 * 仕様セクション5:
 * - 5分足 LONG: MFI上向き、安値切り上げ
 * - 5分足 SHORT: MFI下向き、高値切り下げ
 * - 1分足 LONG: 高値・安値切り上げ
 * - 1分足 SHORT: 高値・安値切り下げ
 */
export function analyzeMtfConditions(
  candles5m: OHLCV[],
  candles1m: OHLCV[],
  direction: 'long' | 'short',
  afterTimestamp: number,
  settings: MfiSettings = DEFAULT_MFI_SETTINGS,
): MtfStatus {
  const tf5m = analyze5mCondition(candles5m, direction, afterTimestamp, settings);
  const tf1m = analyze1mCondition(candles1m, direction, afterTimestamp);
  return { tf5m, tf1m };
}

/**
 * 5分足の反転確認条件
 *
 * 仕様: 確定した足のみ使用、急変検出以降の足を対象とする
 * - LONG: MFI上向き（最新>前回）+ 安値切り上げ
 * - SHORT: MFI下向き（最新<前回）+ 高値切り下げ
 */
function analyze5mCondition(
  candles: OHLCV[],
  direction: 'long' | 'short',
  afterTimestamp: number,
  settings: MfiSettings,
): TfCondition {
  if (candles.length < settings.mfiPeriod + 3) {
    return { mfiTrending: null, priceStructure: null, mfiValue: null, description: 'データ不足', met: false };
  }

  const relevantCandles = candles.filter((c) => c.time * 1000 >= afterTimestamp);
  if (relevantCandles.length < 3) {
    return { mfiTrending: null, priceStructure: null, mfiValue: null, description: '急変後の確定足不足', met: false };
  }

  const mfiCurrent = getLatestMfi(candles, settings.mfiPeriod);
  const mfiPrev = getLatestMfi(candles.slice(0, -1), settings.mfiPeriod);

  let mfiTrending: boolean | null = null;
  if (mfiCurrent !== null && mfiPrev !== null) {
    mfiTrending = direction === 'long' ? mfiCurrent > mfiPrev : mfiCurrent < mfiPrev;
  }

  const last2 = relevantCandles.slice(-2);
  let priceStructure: boolean | null = null;
  if (last2.length >= 2) {
    if (direction === 'long') {
      priceStructure = last2[1].low > last2[0].low;
    } else {
      priceStructure = last2[1].high < last2[0].high;
    }
  }

  const met = mfiTrending === true && priceStructure === true;

  const parts: string[] = [];
  parts.push(`MFI ${mfiCurrent?.toFixed(1) ?? '--'}`);
  if (mfiTrending !== null) {
    parts.push(mfiTrending ? (direction === 'long' ? '上向き' : '下向き') : '方向不一致');
  }
  if (priceStructure !== null) {
    parts.push(priceStructure
      ? (direction === 'long' ? '安値切上げ' : '高値切下げ')
      : (direction === 'long' ? '安値切上げなし' : '高値切下げなし'));
  }

  return { mfiTrending, priceStructure, mfiValue: mfiCurrent, description: parts.join(' / '), met };
}

/**
 * 1分足のエントリー構造確認
 *
 * 仕様: 5分足準備判定以降の確定足を使用
 * - LONG: 高値切り上げ AND 安値切り上げ
 * - SHORT: 高値切り下げ AND 安値切り下げ
 */
function analyze1mCondition(
  candles: OHLCV[],
  direction: 'long' | 'short',
  afterTimestamp: number,
): TfCondition {
  if (candles.length < 3) {
    return { mfiTrending: null, priceStructure: null, mfiValue: null, description: 'データ不足', met: false };
  }

  const relevantCandles = candles.filter((c) => c.time * 1000 >= afterTimestamp);
  if (relevantCandles.length < 3) {
    return { mfiTrending: null, priceStructure: null, mfiValue: null, description: '準備後の確定足不足', met: false };
  }

  const last2 = relevantCandles.slice(-2);
  let priceStructure = false;
  if (last2.length >= 2) {
    if (direction === 'long') {
      priceStructure = last2[1].high > last2[0].high && last2[1].low > last2[0].low;
    } else {
      priceStructure = last2[1].high < last2[0].high && last2[1].low < last2[0].low;
    }
  }

  const avgVol = candles.slice(-21, -1).reduce((s, c) => s + c.volume, 0) / Math.min(20, candles.length - 1);
  const latestVol = candles[candles.length - 1].volume;
  const volIncreasing = avgVol > 0 && latestVol > avgVol;

  const parts: string[] = [];
  if (priceStructure) {
    parts.push(direction === 'long' ? 'HH+HL確認' : 'LH+LL確認');
  } else {
    parts.push(direction === 'long' ? 'HH+HL未成立' : 'LH+LL未成立');
  }
  parts.push(volIncreasing ? '出来高増加' : '出来高通常');

  return {
    mfiTrending: null,
    priceStructure,
    mfiValue: null,
    description: parts.join(' / '),
    met: priceStructure,
  };
}

/**
 * エントリー・利確・損切の表示計算
 *
 * 仕様セクション6:
 * - E: 候補発生時の最新実行可能気配（取得不可なら確定終値）
 * - T: 急変前価格B
 * - S: LONG=E-幅、SHORT=E+幅（固定750 USD初期値）
 * - 無効条件: LONG T≦E、SHORT T≧E、損切幅≦0、PR<下限
 */
export function calcEntrySetup(
  direction: 'long' | 'short',
  currentPrice: number,
  basePrice: number,
  bestBid: number | null,
  bestAsk: number | null,
  settings: MfiSettings = DEFAULT_MFI_SETTINGS,
): EntrySetup | null {
  const isEntryFromQuote = bestBid !== null && bestAsk !== null;
  let entryPrice: number;
  if (direction === 'long') {
    entryPrice = bestAsk ?? currentPrice;
  } else {
    entryPrice = bestBid ?? currentPrice;
  }

  const targetPrice = basePrice;

  let stopLoss: number;
  if (direction === 'long') {
    stopLoss = entryPrice - settings.stopLossWidth;
  } else {
    stopLoss = entryPrice + settings.stopLossWidth;
  }

  const profitWidth = Math.abs(targetPrice - entryPrice);
  const lossWidth = settings.stopLossWidth;

  if (direction === 'long' && targetPrice <= entryPrice) return null;
  if (direction === 'short' && targetPrice >= entryPrice) return null;
  if (lossWidth <= 0) return null;

  const pr = profitWidth / lossWidth;
  const prValid = pr >= settings.prMinimum;

  const quantity = settings.positionAmount / entryPrice;
  const estimatedProfit = quantity * profitWidth;
  const estimatedLoss = quantity * lossWidth;

  return {
    entryPrice,
    targetPrice,
    stopLoss,
    profitWidth,
    lossWidth,
    pr,
    prValid,
    quantity,
    estimatedProfit,
    estimatedLoss,
    isEntryFromQuote,
  };
}
