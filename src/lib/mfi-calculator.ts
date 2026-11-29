import { MFI } from 'technicalindicators';
import { OHLCV } from './types';
import { MfiSeriesPoint, SurgeAuxIndicators } from './mfi-types';

/**
 * MFI (Money Flow Index) を計算し、時系列として返す。
 * technicalindicatorsパッケージのMFIクラスを使用。
 * 仕様: TP=(H+L+C)/3, MF=TP×V, 正負フロー集計, MFI=100×P/(P+Nf)
 *
 * @param candles 確定済みOHLCVデータ（時系列順）
 * @param period MFI期間（デフォルト14）
 * @returns MFI値の時系列（period+1本目から値が出る）
 */
export function calcMfiSeries(candles: OHLCV[], period = 14): MfiSeriesPoint[] {
  if (candles.length < period + 1) return [];

  const high = candles.map((c) => c.high);
  const low = candles.map((c) => c.low);
  const close = candles.map((c) => c.close);
  const volume = candles.map((c) => c.volume);

  const values = MFI.calculate({ high, low, close, volume, period });

  const offset = candles.length - values.length;
  return values.map((v, i) => ({
    time: candles[i + offset].time,
    value: v,
  }));
}

/**
 * 最新の確定MFI値を取得する。
 */
export function getLatestMfi(candles: OHLCV[], period = 14): number | null {
  const series = calcMfiSeries(candles, period);
  if (series.length === 0) return null;
  return series[series.length - 1].value;
}

/**
 * RVWAP (Rolling VWAP) を計算する。
 * 仕様: 直近N本のΣ(TP×V)/ΣV
 *
 * @param candles OHLCVデータ
 * @param lookback ルックバック本数（15分足24本=6時間）
 */
export function calcRvwap(candles: OHLCV[], lookback = 24): number | null {
  if (candles.length < lookback) return null;

  const recent = candles.slice(-lookback);
  let sumTpV = 0;
  let sumV = 0;

  for (const c of recent) {
    const tp = (c.high + c.low + c.close) / 3;
    sumTpV += tp * c.volume;
    sumV += c.volume;
  }

  if (sumV === 0) return null;
  return sumTpV / sumV;
}

/**
 * ATR (Average True Range) をWilder平滑化で計算する。
 * 既存indicators.tsのATRと同じだが、全系列を返す版。
 */
export function calcAtrValue(candles: OHLCV[], period = 14): number | null {
  if (candles.length < period + 1) return null;

  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }

  let atr = trs.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }

  return atr;
}

/**
 * 急変補助指標を計算する。
 * 仕様セクション4.4の独自補助指標。
 */
export function calcSurgeAuxIndicators(
  candles: OHLCV[],
  surgeCandle: OHLCV,
  surgeDirection: 'up' | 'down',
  surgeWidth: number,
  basePrice: number,
): SurgeAuxIndicators {
  const atr = calcAtrValue(candles.slice(0, -1), 14);

  const surgeIntensity = atr && atr > 0 ? surgeWidth / atr : null;

  let initialRecovery: number | null = null;
  if (surgeDirection === 'down') {
    const d = basePrice - surgeCandle.low;
    initialRecovery = d > 0 ? (surgeCandle.close - surgeCandle.low) / d : null;
  } else {
    const u = surgeCandle.high - basePrice;
    initialRecovery = u > 0 ? (surgeCandle.high - surgeCandle.close) / u : null;
  }

  let wickRatio: number | null = null;
  const range = surgeCandle.high - surgeCandle.low;
  if (range > 0) {
    if (surgeDirection === 'down') {
      wickRatio = (Math.min(surgeCandle.open, surgeCandle.close) - surgeCandle.low) / range;
    } else {
      wickRatio = (surgeCandle.high - Math.max(surgeCandle.open, surgeCandle.close)) / range;
    }
  }

  const volLookback = Math.min(20, candles.length - 1);
  let avgVol = 0;
  if (volLookback > 0) {
    const prevCandles = candles.slice(-(volLookback + 1), -1);
    avgVol = prevCandles.reduce((s, c) => s + c.volume, 0) / prevCandles.length;
  }
  const rvol = avgVol > 0 ? surgeCandle.volume / avgVol : null;

  let absorptionRef: number | null = null;
  if (rvol && rvol >= 2 && atr && atr > 0) {
    const priceMove = Math.abs(surgeCandle.close - basePrice);
    absorptionRef = (priceMove / atr) / rvol;
  }

  return { surgeIntensity, initialRecovery, wickRatio, rvol, absorptionRef };
}
