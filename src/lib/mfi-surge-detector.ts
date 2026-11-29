import { OHLCV } from './types';
import { SurgeEvent, MfiSettings, DEFAULT_MFI_SETTINGS } from './mfi-types';
import { getLatestMfi, calcSurgeAuxIndicators } from './mfi-calculator';

let surgeCounter = 0;

function generateSurgeId(): string {
  surgeCounter++;
  return `surge_${Date.now()}_${surgeCounter}`;
}

/**
 * 15分足の急変を検出する（単一足 + 跨ぎ処理）。
 *
 * 仕様セクション4.2:
 * - 単一足: 検出足の直前終値を基準価格Bとする
 * - 跨ぎ処理: 直近2本のローリングウィンドウでも検出
 *   （2本前の終値を基準に、直近2本のHH/LLとの差を計算）
 * - 閾値J以上の方向を急変として検出
 * - 両方向が同時に閾値を満たす場合は方向不明として除外
 * - 直前60分（15分足4本）に同じ閾値の急変がある場合は新規初動を発行しない
 * - 検出足確定時に既にBまで戻った場合は取引対象外
 */
export function detectSurges(
  candles: OHLCV[],
  existingSurges: SurgeEvent[] = [],
  settings: MfiSettings = DEFAULT_MFI_SETTINGS,
): SurgeEvent[] {
  if (candles.length < 2) return [];

  const newSurges: SurgeEvent[] = [];
  const dedupeWindowMs = settings.dedupeWindowMinutes * 60 * 1000;

  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];

    // 単一足検出: 直前終値 vs 当該足のH/L
    const singleBase = candles[i - 1].close;
    const singleUp = curr.high - singleBase;
    const singleDown = singleBase - curr.low;

    // 跨ぎ検出: 2本前の終値 vs 直近2本のHH/LL
    let rollingUp = 0;
    let rollingDown = 0;
    let rollingBase = singleBase;
    if (i >= 2) {
      const prev = candles[i - 1];
      rollingBase = candles[i - 2].close;
      const hh = Math.max(prev.high, curr.high);
      const ll = Math.min(prev.low, curr.low);
      rollingUp = hh - rollingBase;
      rollingDown = rollingBase - ll;
    }

    // より大きい方を採用
    const upSurge = Math.max(singleUp, rollingUp);
    const downSurge = Math.max(singleDown, rollingDown);
    const basePrice = upSurge === rollingUp && rollingUp > singleUp ? rollingBase
      : downSurge === rollingDown && rollingDown > singleDown ? rollingBase
      : singleBase;

    const isUpSurge = upSurge >= settings.surgeThreshold;
    const isDownSurge = downSurge >= settings.surgeThreshold;

    if (isUpSurge && isDownSurge) continue;
    if (!isUpSurge && !isDownSurge) continue;

    const direction = isUpSurge ? 'up' as const : 'down' as const;
    const surgeWidth = isUpSurge ? upSurge : downSurge;
    const isLargeScale = surgeWidth >= settings.largeScaleThreshold;

    // 既にBまで戻った場合は除外
    if (direction === 'down' && curr.close >= basePrice) continue;
    if (direction === 'up' && curr.close <= basePrice) continue;

    const candleTime = curr.time * 1000;
    const allSurges = [...existingSurges, ...newSurges];
    const isDuplicate = allSurges.some((s) => {
      const timeDiff = Math.abs(candleTime - s.candleOpenTime);
      return timeDiff < dedupeWindowMs && s.direction === direction;
    });
    if (isDuplicate) continue;

    const candlesForMfi = candles.slice(0, i + 1);
    const mfiAtDetection = getLatestMfi(candlesForMfi, settings.mfiPeriod);

    const aux = calcSurgeAuxIndicators(
      candlesForMfi, curr, direction, surgeWidth, basePrice,
    );

    newSurges.push({
      id: generateSurgeId(),
      detectedAt: Date.now(),
      candleOpenTime: candleTime,
      candleCloseTime: candleTime + 15 * 60 * 1000,
      direction,
      surgeWidth,
      basePrice,
      isLargeScale,
      mfiAtDetection,
      candle: curr,
      aux,
    });
  }

  return newSurges;
}

/**
 * 直近の急変を検出する（コールドスタート対応）。
 * 監視期限内の全キャンドルをスキャンし、有効な急変を返す。
 */
export function detectRecentSurges(
  candles: OHLCV[],
  existingSurges: SurgeEvent[] = [],
  settings: MfiSettings = DEFAULT_MFI_SETTINGS,
): SurgeEvent[] {
  if (candles.length < settings.mfiPeriod + 2) return [];

  const windowMs = settings.watchTimeoutMinutes * 60 * 1000;
  const now = Date.now();
  const relevantCandles = candles.slice(-Math.max(settings.mfiPeriod + 2, 30));
  const surges = detectSurges(relevantCandles, existingSurges, settings);

  // 有効期限内のものだけ返す
  return surges.filter((s) => now - s.candleOpenTime < windowMs);
}

/**
 * MFI過熱条件を判定する。
 *
 * 仕様セクション5:
 * - 急落: MFI(14) < 20 → LONG候補
 * - 急騰: MFI(14) > 80 → SHORT候補
 */
export function checkMfiOverheat(
  mfiValue: number | null,
  surgeDirection: 'up' | 'down',
  settings: MfiSettings = DEFAULT_MFI_SETTINGS,
): boolean {
  if (mfiValue === null) return false;

  if (surgeDirection === 'down') {
    return mfiValue < settings.mfiOverheatLow;
  } else {
    return mfiValue > settings.mfiOverheatHigh;
  }
}
