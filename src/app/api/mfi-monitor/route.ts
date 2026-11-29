import { NextResponse } from 'next/server';
import { getKlines } from '@/lib/hyperliquid';
import { calcMfiSeries, getLatestMfi, calcRvwap, calcAtrValue } from '@/lib/mfi-calculator';
import { detectLatestSurge } from '@/lib/mfi-surge-detector';
import { getCurrentState, getEventLog, processSurgeEvent, tickState, resetState, dismissState } from '@/lib/mfi-state-machine';
import { MfiMonitorResult, MfiSettings, DEFAULT_MFI_SETTINGS, DataQualityInfo } from '@/lib/mfi-types';

const CANDLE_COUNT = 100;
const MIN_CANDLES = 20;
const STALE_THRESHOLD_MS = 5 * 60 * 1000;

let recentSurgesCache: import('@/lib/mfi-types').SurgeEvent[] = [];
const MAX_RECENT_SURGES = 50;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');

  if (action === 'reset') {
    resetState();
    recentSurgesCache = [];
    return NextResponse.json({ ok: true, message: 'State reset' });
  }

  if (action === 'dismiss') {
    dismissState();
    return NextResponse.json({ ok: true, message: 'State dismissed' });
  }

  const thresholdParam = searchParams.get('threshold');
  const settings: MfiSettings = {
    ...DEFAULT_MFI_SETTINGS,
    ...(thresholdParam ? { surgeThreshold: parseInt(thresholdParam, 10) } : {}),
  };

  try {
    const candles = await getKlines('BTC', '15m', CANDLE_COUNT);

    if (!candles || candles.length < MIN_CANDLES) {
      return NextResponse.json(
        { error: 'Insufficient candle data', candleCount: candles?.length ?? 0 },
        { status: 503 },
      );
    }

    const dataQuality = assessDataQuality(candles, settings);
    const mfiSeries = calcMfiSeries(candles, settings.mfiPeriod);
    const latestMfi = getLatestMfi(candles, settings.mfiPeriod);
    const atr14 = calcAtrValue(candles, 14);
    const rvwap = calcRvwap(candles, 24);
    const latestPrice = candles[candles.length - 1].close;

    const newSurge = detectLatestSurge(candles, recentSurgesCache, settings);
    if (newSurge) {
      recentSurgesCache.push(newSurge);
      if (recentSurgesCache.length > MAX_RECENT_SURGES) {
        recentSurgesCache = recentSurgesCache.slice(-MAX_RECENT_SURGES);
      }
      processSurgeEvent(newSurge, settings);
    }

    tickState(latestPrice, latestMfi, settings);

    const result: MfiMonitorResult = {
      currentState: getCurrentState(),
      recentSurges: recentSurgesCache.slice(-10),
      mfiSeries,
      latestMfi,
      latestPrice,
      atr14,
      rvwap,
      eventLog: getEventLog().slice(-20),
      updatedAt: Date.now(),
      dataQuality,
    };

    return NextResponse.json(result);
  } catch (err) {
    console.error('[MFI Monitor] Error:', err);
    return NextResponse.json(
      { error: 'MFI monitor error', detail: String(err) },
      { status: 500 },
    );
  }
}

function assessDataQuality(candles: import('@/lib/types').OHLCV[], settings: MfiSettings): DataQualityInfo {
  const requiredCandles = settings.mfiPeriod + 2;
  const lastCandle = candles[candles.length - 1];
  const lastUpdateTime = lastCandle.time * 1000;
  const isStale = Date.now() - lastUpdateTime > STALE_THRESHOLD_MS;

  let hasGaps = false;
  const intervalMs = 15 * 60 * 1000;
  for (let i = 1; i < candles.length; i++) {
    const diff = (candles[i].time - candles[i - 1].time) * 1000;
    if (diff > intervalMs * 1.5) {
      hasGaps = true;
      break;
    }
  }

  return {
    totalCandles: candles.length,
    requiredCandles,
    hasGaps,
    lastUpdateTime,
    isStale,
  };
}
