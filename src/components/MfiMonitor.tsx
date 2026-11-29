'use client';

import { useEffect, useState, useCallback } from 'react';
import { MfiMonitorResult, MfiState, SurgeEvent } from '@/lib/mfi-types';

const POLL_INTERVAL = 10_000;

function stateLabel(state: MfiState): { text: string; color: string; bg: string } {
  switch (state) {
    case 'WAIT': return { text: '待機', color: 'text-gray-400', bg: 'bg-gray-700/50' };
    case 'WATCH_LONG': return { text: 'LONG監視中', color: 'text-green-400', bg: 'bg-green-900/40' };
    case 'WATCH_SHORT': return { text: 'SHORT監視中', color: 'text-red-400', bg: 'bg-red-900/40' };
    case 'READY': return { text: 'エントリー準備', color: 'text-yellow-400', bg: 'bg-yellow-900/40' };
    case 'ENTRY_CANDIDATE': return { text: '候補', color: 'text-cyan-400', bg: 'bg-cyan-900/40' };
    case 'EXPIRED': return { text: '期限切れ', color: 'text-gray-500', bg: 'bg-gray-700/30' };
    case 'INVALID': return { text: '無効', color: 'text-gray-500', bg: 'bg-gray-700/30' };
  }
}

function mfiBarColor(value: number): string {
  if (value >= 80) return 'bg-red-500';
  if (value <= 20) return 'bg-green-500';
  if (value >= 70) return 'bg-red-400/60';
  if (value <= 30) return 'bg-green-400/60';
  return 'bg-blue-500/50';
}

function fmt(n: number, d = 0): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function fmtTimeShort(ts: number): string {
  return new Date(ts).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
}

export default function MfiMonitor() {
  const [data, setData] = useState<MfiMonitorResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [logExpanded, setLogExpanded] = useState(false);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/mfi-monitor');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setData(json);
      setError(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    const id = setInterval(fetchData, POLL_INTERVAL);
    return () => clearInterval(id);
  }, [fetchData]);

  if (!data && !error) {
    return (
      <div className="bg-gray-800 rounded-lg p-4">
        <h2 className="text-lg font-bold text-white mb-2">MFI 急変監視</h2>
        <div className="text-sm text-gray-500">読み込み中...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-gray-800 rounded-lg p-4">
        <h2 className="text-lg font-bold text-white mb-2">MFI 急変監視</h2>
        <div className="text-sm text-red-400">エラー: {error}</div>
        <button onClick={fetchData} className="mt-2 text-xs text-blue-400 hover:text-blue-300">再取得</button>
      </div>
    );
  }

  if (!data) return null;

  const { currentState, latestMfi, latestPrice, atr14, rvwap, dataQuality, recentSurges, eventLog } = data;
  const sl = stateLabel(currentState.state);
  const isActive = currentState.state === 'WATCH_LONG' || currentState.state === 'WATCH_SHORT';
  const remaining = currentState.expiresAt ? Math.max(0, currentState.expiresAt - Date.now()) : null;
  const remainingMin = remaining !== null ? Math.ceil(remaining / 60000) : null;

  return (
    <div className="bg-gray-800 rounded-lg p-4">
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-lg font-bold text-white">
          MFI 急変監視
          <span className="text-xs font-normal text-gray-500 ml-2">BTC / 15分足</span>
        </h2>
        <div className="flex items-center gap-2">
          {dataQuality.isStale && (
            <span className="text-xs text-yellow-500 px-1.5 py-0.5 bg-yellow-900/30 rounded">データ遅延</span>
          )}
          <span className="text-xs text-gray-500">更新 {fmtTime(data.updatedAt)}</span>
          <button
            onClick={fetchData}
            disabled={loading}
            className="text-xs text-gray-400 hover:text-white border border-gray-600 rounded px-2 py-0.5 transition-colors disabled:opacity-50"
          >
            {loading ? '...' : '更新'}
          </button>
        </div>
      </div>

      {/* State Banner */}
      <div className={`${sl.bg} border border-gray-600/30 rounded-lg p-3 mb-3`}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className={`text-lg font-bold ${sl.color}`}>
              状態：{sl.text}
            </span>
            {isActive && currentState.surgeEvent && (
              <span className="text-sm text-gray-300">
                急変幅：{currentState.surgeEvent.direction === 'up' ? '+' : '-'}${fmt(currentState.surgeEvent.surgeWidth)}
              </span>
            )}
          </div>
          {remainingMin !== null && remainingMin > 0 && (
            <span className={`text-xs px-2 py-0.5 rounded ${
              remainingMin <= 10 ? 'text-yellow-400 bg-yellow-900/30' : 'text-gray-400 bg-gray-700/50'
            }`}>
              残り{remainingMin}分
            </span>
          )}
        </div>

        {/* Active surge details */}
        {isActive && currentState.surgeEvent && (
          <div className="mt-2 grid grid-cols-3 gap-3 text-sm">
            <div>
              <span className="text-gray-500 text-xs">目標 (B)</span>
              <div className="text-white font-mono">${fmt(currentState.surgeEvent.basePrice)}</div>
            </div>
            <div>
              <span className="text-gray-500 text-xs">現在価格</span>
              <div className="text-white font-mono">${fmt(latestPrice)}</div>
            </div>
            <div>
              <span className="text-gray-500 text-xs">差額</span>
              <div className={`font-mono ${
                currentState.state === 'WATCH_LONG'
                  ? (currentState.surgeEvent.basePrice - latestPrice > 0 ? 'text-green-400' : 'text-red-400')
                  : (latestPrice - currentState.surgeEvent.basePrice > 0 ? 'text-red-400' : 'text-green-400')
              }`}>
                ${fmt(Math.abs(currentState.surgeEvent.basePrice - latestPrice))}
              </div>
            </div>
          </div>
        )}

        {currentState.invalidReason && (
          <div className="mt-2 text-xs text-gray-400">理由: {currentState.invalidReason}</div>
        )}
      </div>

      {/* MFI & Indicators Row */}
      <div className="grid grid-cols-4 gap-2 mb-3">
        <div className="bg-gray-750 rounded p-2">
          <div className="text-xs text-gray-500 mb-1">MFI(14)</div>
          {latestMfi !== null ? (
            <>
              <div className={`text-lg font-bold font-mono ${
                latestMfi >= 80 ? 'text-red-400' : latestMfi <= 20 ? 'text-green-400' : 'text-white'
              }`}>
                {latestMfi.toFixed(1)}
              </div>
              <div className="mt-1 h-1.5 bg-gray-700 rounded-full overflow-hidden">
                <div className={`h-full rounded-full ${mfiBarColor(latestMfi)}`} style={{ width: `${latestMfi}%` }} />
              </div>
              <div className="flex justify-between text-[10px] text-gray-600 mt-0.5">
                <span>0</span><span>20</span><span>80</span><span>100</span>
              </div>
            </>
          ) : (
            <div className="text-sm text-gray-500">--</div>
          )}
        </div>

        <div className="bg-gray-750 rounded p-2">
          <div className="text-xs text-gray-500 mb-1">ATR(14)</div>
          <div className="text-lg font-bold font-mono text-white">
            {atr14 !== null ? `$${fmt(atr14)}` : '--'}
          </div>
        </div>

        <div className="bg-gray-750 rounded p-2">
          <div className="text-xs text-gray-500 mb-1">RVWAP (6h)</div>
          <div className="text-lg font-bold font-mono text-white">
            {rvwap !== null ? `$${fmt(rvwap)}` : '--'}
          </div>
        </div>

        <div className="bg-gray-750 rounded p-2">
          <div className="text-xs text-gray-500 mb-1">BTC価格</div>
          <div className="text-lg font-bold font-mono text-white">${fmt(latestPrice)}</div>
        </div>
      </div>

      {/* Condition Checklist — always visible */}
      <div className="bg-gray-750 rounded-lg p-3 mb-3">
        <div className="text-xs text-gray-500 mb-2 font-medium">判定条件</div>
        <div className="space-y-1.5">
          {/* 15m surge */}
          <ConditionRow
            label="15分足"
            condition="急変 ≥ $500"
            met={currentState.surgeEvent !== null}
            detail={currentState.surgeEvent
              ? `${currentState.surgeEvent.direction === 'up' ? '急騰' : '急落'} $${fmt(currentState.surgeEvent.surgeWidth)}${currentState.surgeEvent.isLargeScale ? ' (大規模)' : ''}`
              : undefined}
          />
          {/* 15m MFI overheat */}
          <ConditionRow
            label="15分足"
            condition={currentState.surgeEvent?.direction === 'up' ? 'MFI > 80' : 'MFI < 20'}
            met={latestMfi !== null && (latestMfi < 20 || latestMfi > 80)}
            detail={latestMfi !== null ? `MFI ${latestMfi.toFixed(1)}` : undefined}
          />
          {/* 5m reversal */}
          <ConditionRow
            label="5分足"
            condition={currentState.surgeEvent?.direction === 'down'
              ? 'MFI上向き + 安値切上げ'
              : 'MFI下向き + 高値切下げ'}
            met={currentState.mtfStatus?.tf5m.met ?? false}
            detail={currentState.mtfStatus?.tf5m.description}
            pending={!currentState.surgeEvent}
          />
          {/* 1m entry structure */}
          <ConditionRow
            label="1分足"
            condition={currentState.surgeEvent?.direction === 'down'
              ? 'HH + HL（高値安値切上げ）'
              : 'LH + LL（高値安値切下げ）'}
            met={currentState.mtfStatus?.tf1m.met ?? false}
            detail={currentState.mtfStatus?.tf1m.description}
            pending={currentState.state !== 'READY' && currentState.state !== 'ENTRY_CANDIDATE'}
          />
          {/* PR minimum */}
          <ConditionRow
            label="リスク"
            condition="PR ≥ 2.0"
            met={currentState.entrySetup?.prValid ?? false}
            detail={currentState.entrySetup ? `PR ${currentState.entrySetup.pr.toFixed(2)}` : undefined}
            pending={!currentState.entrySetup}
          />
        </div>
      </div>

      {/* Entry Setup (visible when ENTRY_CANDIDATE or READY with setup) */}
      {currentState.entrySetup && (currentState.state === 'ENTRY_CANDIDATE' || currentState.state === 'READY') && (
        <div className={`rounded-lg p-3 mb-3 border ${
          currentState.entrySetup.prValid
            ? 'bg-cyan-900/20 border-cyan-700/30'
            : 'bg-gray-700/30 border-gray-600/30'
        }`}>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-bold text-white">参考エントリー</span>
            {!currentState.entrySetup.isEntryFromQuote && (
              <span className="text-xs text-yellow-500">※終値ベース</span>
            )}
          </div>
          <div className="grid grid-cols-3 gap-3 text-sm mb-2">
            <div>
              <span className="text-gray-500 text-xs">参考価格 E</span>
              <div className="text-white font-mono font-bold">${fmt(currentState.entrySetup.entryPrice)}</div>
            </div>
            <div>
              <span className="text-gray-500 text-xs">目標 T</span>
              <div className="text-green-400 font-mono font-bold">${fmt(currentState.entrySetup.targetPrice)}</div>
            </div>
            <div>
              <span className="text-gray-500 text-xs">損切 S</span>
              <div className="text-red-400 font-mono font-bold">${fmt(currentState.entrySetup.stopLoss)}</div>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3 text-sm">
            <div>
              <span className="text-gray-500 text-xs">PR</span>
              <div className={`font-mono font-bold ${currentState.entrySetup.prValid ? 'text-cyan-400' : 'text-yellow-500'}`}>
                {currentState.entrySetup.pr.toFixed(2)}
                {!currentState.entrySetup.prValid && ' (下限未達)'}
              </div>
            </div>
            <div>
              <span className="text-gray-500 text-xs">利益幅</span>
              <div className="text-green-400 font-mono">${fmt(currentState.entrySetup.profitWidth)}</div>
            </div>
            <div>
              <span className="text-gray-500 text-xs">損失幅</span>
              <div className="text-red-400 font-mono">${fmt(currentState.entrySetup.lossWidth)}</div>
            </div>
          </div>
          <div className="mt-2 pt-2 border-t border-gray-700/30 grid grid-cols-2 gap-3 text-xs">
            <div>
              <span className="text-gray-500">想定利益 ($5,000)</span>
              <span className="text-green-400 font-mono ml-2">+${fmt(currentState.entrySetup.estimatedProfit, 1)}</span>
            </div>
            <div>
              <span className="text-gray-500">想定損失</span>
              <span className="text-red-400 font-mono ml-2">-${fmt(currentState.entrySetup.estimatedLoss, 1)}</span>
            </div>
          </div>
        </div>
      )}

      {/* Expandable sections */}
      <div className="space-y-2">
        {/* Recent Surges */}
        <button
          onClick={() => setExpanded(!expanded)}
          className="w-full flex items-center justify-between text-xs text-gray-400 hover:text-gray-300 transition-colors"
        >
          <span>直近の急変イベント ({recentSurges.length}件)</span>
          <span>{expanded ? '▲' : '▼'}</span>
        </button>

        {expanded && (
          <div className="space-y-1">
            {recentSurges.length === 0 ? (
              <div className="text-xs text-gray-600 py-2">検出された急変はありません</div>
            ) : (
              recentSurges.slice().reverse().map((surge) => (
                <SurgeRow key={surge.id} surge={surge} />
              ))
            )}
          </div>
        )}

        {/* Event Log */}
        <button
          onClick={() => setLogExpanded(!logExpanded)}
          className="w-full flex items-center justify-between text-xs text-gray-400 hover:text-gray-300 transition-colors"
        >
          <span>イベントログ ({eventLog.length}件)</span>
          <span>{logExpanded ? '▲' : '▼'}</span>
        </button>

        {logExpanded && (
          <div className="max-h-48 overflow-y-auto space-y-1">
            {eventLog.length === 0 ? (
              <div className="text-xs text-gray-600 py-2">ログはありません</div>
            ) : (
              eventLog.slice().reverse().map((entry) => (
                <div key={entry.id} className="text-xs text-gray-400 py-1 border-b border-gray-700/30">
                  <span className="text-gray-500 font-mono">{fmtTimeShort(entry.timestamp)}</span>
                  <span className="ml-2">{entry.reason}</span>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Data quality warning */}
      {dataQuality.hasGaps && (
        <div className="mt-3 text-xs text-yellow-500/80">
          ⚠ データに欠損があります。判定精度が低下する可能性があります。
        </div>
      )}
    </div>
  );
}

function SurgeRow({ surge }: { surge: SurgeEvent }) {
  const isDown = surge.direction === 'down';
  return (
    <div className="flex items-center gap-2 text-xs bg-gray-750 rounded p-2 border border-gray-700/30">
      <span className={`px-1.5 py-0.5 rounded font-bold ${
        isDown ? 'text-red-400 bg-red-900/30' : 'text-green-400 bg-green-900/30'
      }`}>
        {isDown ? '急落' : '急騰'}
      </span>
      <span className="text-white font-mono">${fmt(surge.surgeWidth)}</span>
      {surge.isLargeScale && (
        <span className="text-yellow-400 bg-yellow-900/30 px-1 rounded">大規模</span>
      )}
      <span className="text-gray-400">
        MFI {surge.mfiAtDetection?.toFixed(1) ?? '--'}
      </span>
      <span className={`px-1.5 py-0.5 rounded ${
        surge.mfiAtDetection !== null && (
          (isDown && surge.mfiAtDetection < 20) || (!isDown && surge.mfiAtDetection > 80)
        ) ? 'text-cyan-400 bg-cyan-900/30' : 'text-gray-500 bg-gray-700/30'
      }`}>
        {surge.mfiAtDetection !== null && (
          (isDown && surge.mfiAtDetection < 20) || (!isDown && surge.mfiAtDetection > 80)
        ) ? '過熱成立' : '過熱なし'}
      </span>
      <span className="text-gray-500 ml-auto">B=${fmt(surge.basePrice)}</span>
      <span className="text-gray-600">{fmtTimeShort(surge.candleOpenTime)}</span>
      {surge.aux && (
        <span className="text-gray-600" title={`強度${surge.aux.surgeIntensity?.toFixed(1) ?? '-'} / 回復${surge.aux.initialRecovery ? (surge.aux.initialRecovery * 100).toFixed(0) + '%' : '-'} / ヒゲ${surge.aux.wickRatio ? (surge.aux.wickRatio * 100).toFixed(0) + '%' : '-'} / RVOL${surge.aux.rvol?.toFixed(1) ?? '-'}`}>
          ℹ️
        </span>
      )}
    </div>
  );
}

function ConditionRow({ label, condition, met, detail, pending }: {
  label: string;
  condition: string;
  met: boolean;
  detail?: string;
  pending?: boolean;
}) {
  const iconColor = pending ? 'text-gray-600' : met ? 'text-cyan-400' : 'text-gray-500';
  const textColor = pending ? 'text-gray-600' : met ? 'text-white' : 'text-gray-400';
  const badgeStyle = pending
    ? 'text-gray-600 bg-gray-800/50'
    : met
    ? 'text-cyan-400 bg-cyan-900/30'
    : 'text-gray-500 bg-gray-700/30';

  return (
    <div className="flex items-start gap-2 text-xs py-0.5">
      <span className={`${iconColor} text-sm w-4 text-center mt-0.5`}>{pending ? '○' : met ? '●' : '○'}</span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-gray-500 w-12 shrink-0">{label}</span>
          <span className={`${textColor}`}>{condition}</span>
          <span className={`px-1.5 py-0.5 rounded shrink-0 ${badgeStyle}`}>
            {pending ? '待機' : met ? '成立' : '未成立'}
          </span>
        </div>
        {detail && (
          <div className="ml-14 text-gray-400 font-mono mt-0.5">{detail}</div>
        )}
      </div>
    </div>
  );
}
