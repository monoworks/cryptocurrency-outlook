import { NextResponse } from 'next/server';
import { getKlines, getOrderBookDepth } from '@/lib/hyperliquid';
import { calcMfiSeries, getLatestMfi, calcRvwap, calcAtrValue } from '@/lib/mfi-calculator';
import { detectLatestSurge } from '@/lib/mfi-surge-detector';
import { getCurrentState, getEventLog, processSurgeEvent, tickState, resetState, dismissState, shouldNotifyCandidate } from '@/lib/mfi-state-machine';
import { analyzeMtfConditions, calcEntrySetup } from '@/lib/mfi-mtf-analyzer';
import { notifyMfiCandidate } from '@/lib/telegram';
import { MfiMonitorResult, MfiSettings, DEFAULT_MFI_SETTINGS, DataQualityInfo } from '@/lib/mfi-types';

const CANDLE_COUNT_15M = 100;
const CANDLE_COUNT_5M = 100;
const CANDLE_COUNT_1M = 100;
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

  if (action === 'test-notify') {
    try {
      const { sendTestNotification } = await import('@/lib/telegram');
      const ok = await sendTestNotification();
      return NextResponse.json({ ok, message: ok ? 'テスト通知を送信しました' : 'Telegram設定を確認してください' });
    } catch (err) {
      return NextResponse.json({ ok: false, message: String(err) }, { status: 500 });
    }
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
    const [candles15m, candles5m, candles1m] = await Promise.all([
      getKlines('BTC', '15m', CANDLE_COUNT_15M),
      getKlines('BTC', '5m', CANDLE_COUNT_5M),
      getKlines('BTC', '1m', CANDLE_COUNT_1M),
    ]);

    if (!candles15m || candles15m.length < MIN_CANDLES) {
      return NextResponse.json(
        { error: 'Insufficient candle data', candleCount: candles15m?.length ?? 0 },
        { status: 503 },
      );
    }

    const dataQuality = assessDataQuality(candles15m, settings);
    const mfiSeries = calcMfiSeries(candles15m, settings.mfiPeriod);
    const latestMfi = getLatestMfi(candles15m, settings.mfiPeriod);
    const atr14 = calcAtrValue(candles15m, 14);
    const rvwap = calcRvwap(candles15m, 24);
    const latestPrice = candles15m[candles15m.length - 1].close;

    const newSurge = detectLatestSurge(candles15m, recentSurgesCache, settings);
    if (newSurge) {
      recentSurgesCache.push(newSurge);
      if (recentSurgesCache.length > MAX_RECENT_SURGES) {
        recentSurgesCache = recentSurgesCache.slice(-MAX_RECENT_SURGES);
      }
      processSurgeEvent(newSurge, settings);
    }

    const state = getCurrentState();
    const isWatching = state.state === 'WATCH_LONG' || state.state === 'WATCH_SHORT' || state.state === 'READY';

    let mtfStatus = undefined;
    let entrySetup = undefined;

    if (isWatching && state.surgeEvent && candles5m.length > 0 && candles1m.length > 0) {
      const direction = state.surgeEvent.direction === 'down' ? 'long' as const : 'short' as const;
      const afterTimestamp = state.enteredAt;
      const readyTimestamp = state.readyAt ?? state.enteredAt;

      mtfStatus = analyzeMtfConditions(
        candles5m, candles1m, direction,
        state.state === 'READY' ? readyTimestamp : afterTimestamp,
        settings,
      );

      if (mtfStatus.tf5m.met && mtfStatus.tf1m.met) {
        let bestBid: number | null = null;
        let bestAsk: number | null = null;
        try {
          const book = await getOrderBookDepth('BTC');
          if (book.bids.length > 0) bestBid = book.bids[0][0];
          if (book.asks.length > 0) bestAsk = book.asks[0][0];
        } catch { /* ignore */ }

        entrySetup = calcEntrySetup(direction, latestPrice, state.surgeEvent.basePrice, bestBid, bestAsk, settings);
      }
    }

    tickState(latestPrice, latestMfi, settings, mtfStatus, entrySetup);

    if (shouldNotifyCandidate()) {
      const updatedState = getCurrentState();
      notifyMfiCandidate(updatedState).catch((err) =>
        console.error('[MFI Monitor] Telegram notification failed:', err)
      );
    }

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
