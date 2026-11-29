import { NextResponse } from 'next/server';
import { getKlines, getOrderBookDepth } from '@/lib/hyperliquid';
import { calcMfiSeries, getLatestMfi, calcRvwap, calcAtrValue } from '@/lib/mfi-calculator';
import { detectRecentSurges } from '@/lib/mfi-surge-detector';
import {
  ensureInitialized, getCurrentState, getEventLog,
  processSurgeEvent, evaluateMfiCondition, tickState,
  resetState, dismissState, shouldNotifyCandidate,
} from '@/lib/mfi-state-machine';
import { analyzeMtfConditions, calcEntrySetup } from '@/lib/mfi-mtf-analyzer';
import { notifyMfiCandidate, sendTestNotification } from '@/lib/telegram';
import { saveSurges, loadSurges } from '@/lib/mfi-state-store';
import { MfiMonitorResult, DEFAULT_MFI_SETTINGS, DataQualityInfo } from '@/lib/mfi-types';
import type { MfiSettings } from '@/lib/mfi-types';

const CANDLE_COUNT_15M = 100;
const CANDLE_COUNT_5M = 100;
const CANDLE_COUNT_1M = 100;
const MIN_CANDLES = 20;
const STALE_THRESHOLD_MS = 5 * 60 * 1000;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');

  // コールドスタート時にRedisから状態を復元
  await ensureInitialized();

  if (action === 'reset') {
    await resetState();
    return NextResponse.json({ ok: true, message: 'State reset' });
  }

  if (action === 'dismiss') {
    dismissState();
    return NextResponse.json({ ok: true, message: 'State dismissed' });
  }

  if (action === 'test-notify') {
    try {
      const ok = await sendTestNotification();
      return NextResponse.json({ ok, message: ok ? 'テスト通知を送信しました' : 'Telegram設定を確認してください' });
    } catch (err) {
      return NextResponse.json({ ok: false, message: String(err) }, { status: 500 });
    }
  }

  const thresholdParam = searchParams.get('threshold');
  const settings: MfiSettings = {
    ...DEFAULT_MFI_SETTINGS,
    ...(thresholdParam ? { surgeThreshold: parseInt(thresholdParam, 10) } : {}),
  };

  try {
    // 15分足・5分足・1分足を並列取得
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

    // 既存の急変をRedisから復元
    let recentSurges = await loadSurges();

    // 新しい急変を検出（コールドスタート対応: 有効期限内の全キャンドルをスキャン）
    const newSurges = detectRecentSurges(candles15m, recentSurges, settings);
    for (const surge of newSurges) {
      await processSurgeEvent(surge, settings);
      recentSurges.push(surge);
    }

    // 有効期限切れの急変を除去
    const windowMs = settings.watchTimeoutMinutes * 60 * 1000;
    const now = Date.now();
    recentSurges = recentSurges.filter((s) => now - s.candleOpenTime < windowMs);
    await saveSurges(recentSurges);

    // 急変検知とMFI判定の分離: WAIT状態なら、有効な急変＋現在のMFIで再評価
    await evaluateMfiCondition(recentSurges, latestMfi, latestPrice, settings);

    // 5分足・1分足のMTF分析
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

    await tickState(latestPrice, latestMfi, settings, mtfStatus, entrySetup);

    // ENTRY_CANDIDATE通知（重複防止: Redis管理）
    if (await shouldNotifyCandidate()) {
      const updatedState = getCurrentState();
      notifyMfiCandidate(updatedState).catch((err) =>
        console.error('[MFI Monitor] Telegram notification failed:', err)
      );
    }

    const result: MfiMonitorResult = {
      currentState: getCurrentState(),
      recentSurges: recentSurges.slice(-10),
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
