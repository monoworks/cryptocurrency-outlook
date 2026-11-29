import {
  MfiState, MfiStateEntry, MfiEventLogEntry,
  SurgeEvent, MfiSettings, DEFAULT_MFI_SETTINGS,
  MtfStatus, EntrySetup,
} from './mfi-types';
import { checkMfiOverheat } from './mfi-surge-detector';

const MAX_LOG_ENTRIES = 200;

let eventLog: MfiEventLogEntry[] = [];
let currentState: MfiStateEntry = {
  state: 'WAIT',
  surgeEvent: null,
  mfi15m: null,
  enteredAt: Date.now(),
  expiresAt: null,
};

let logCounter = 0;

function generateLogId(): string {
  logCounter++;
  return `mfi_log_${Date.now()}_${logCounter}`;
}

function addLogEntry(entry: Omit<MfiEventLogEntry, 'id' | 'timestamp'>): void {
  eventLog.push({
    id: generateLogId(),
    timestamp: Date.now(),
    ...entry,
  });
  if (eventLog.length > MAX_LOG_ENTRIES) {
    eventLog = eventLog.slice(-MAX_LOG_ENTRIES);
  }
}

/**
 * 現在の状態を取得する。
 */
export function getCurrentState(): MfiStateEntry {
  return { ...currentState };
}

/**
 * イベントログを取得する。
 */
export function getEventLog(): MfiEventLogEntry[] {
  return [...eventLog];
}

/**
 * 状態をリセットする（テスト・再起動用）。
 */
export function resetState(): void {
  currentState = {
    state: 'WAIT',
    surgeEvent: null,
    mfi15m: null,
    enteredAt: Date.now(),
    expiresAt: null,
  };
}

/**
 * 急変イベントを処理し、状態遷移を行う。
 *
 * 仕様セクション5.1:
 * - WAIT → 急変＋MFI条件成立でWATCH_LONG/WATCH_SHORTへ
 * - 監視期限超過でEXPIREDへ
 * - 目標価格Bに到達、逆方向イベント成立でINVALIDへ
 */
export function processSurgeEvent(
  surge: SurgeEvent,
  settings: MfiSettings = DEFAULT_MFI_SETTINGS,
): MfiStateEntry {
  const isOverheated = checkMfiOverheat(surge.mfiAtDetection, surge.direction, settings);

  addLogEntry({
    eventType: 'surge_detected',
    surgeEventId: surge.id,
    mfiValue: surge.mfiAtDetection,
    price: surge.candle.close,
    reason: `急変検出: ${surge.direction === 'up' ? '急騰' : '急落'} $${surge.surgeWidth.toFixed(0)}, MFI=${surge.mfiAtDetection?.toFixed(1) ?? '不明'}, 過熱=${isOverheated ? '成立' : '未成立'}`,
    settings,
  });

  if (!isOverheated) return currentState;

  if (currentState.state !== 'WAIT') {
    if (currentState.surgeEvent) {
      const isOppositeDirection = currentState.surgeEvent.direction !== surge.direction;
      if (isOppositeDirection) {
        transitionTo('INVALID', '逆方向イベント成立', settings);
      }
    }
  }

  const targetState: MfiState = surge.direction === 'down' ? 'WATCH_LONG' : 'WATCH_SHORT';
  const timeoutMs = settings.watchTimeoutMinutes * 60 * 1000;

  const prevState = currentState.state;
  currentState = {
    state: targetState,
    surgeEvent: surge,
    mfi15m: surge.mfiAtDetection,
    enteredAt: Date.now(),
    expiresAt: Date.now() + timeoutMs,
  };

  addLogEntry({
    eventType: 'state_change',
    surgeEventId: surge.id,
    fromState: prevState,
    toState: targetState,
    mfiValue: surge.mfiAtDetection,
    price: surge.candle.close,
    reason: `${targetState}開始: 急変幅$${surge.surgeWidth.toFixed(0)}, 目標$${surge.basePrice.toFixed(0)}`,
    settings,
  });

  return { ...currentState };
}

/**
 * 定期的なチェックで状態を更新する。
 * - 期限切れの確認
 * - 目標価格到達の確認
 * - 5分足・1分足条件による状態遷移
 */
export function tickState(
  currentPrice: number,
  latestMfi: number | null,
  settings: MfiSettings = DEFAULT_MFI_SETTINGS,
  mtfStatus?: MtfStatus,
  entrySetup?: EntrySetup | null,
): MfiStateEntry {
  if (currentState.state === 'WAIT' || currentState.state === 'INVALID' || currentState.state === 'EXPIRED') {
    return { ...currentState };
  }

  if (currentState.expiresAt && Date.now() > currentState.expiresAt) {
    transitionTo('EXPIRED', '監視期限超過', settings);
    return { ...currentState };
  }

  if (currentState.surgeEvent) {
    const target = currentState.surgeEvent.basePrice;
    const isWatchOrReady = currentState.state === 'WATCH_LONG' || currentState.state === 'WATCH_SHORT' || currentState.state === 'READY';
    if (isWatchOrReady) {
      if ((currentState.state === 'WATCH_LONG' || (currentState.state === 'READY' && currentState.surgeEvent.direction === 'down')) && currentPrice >= target) {
        transitionTo('INVALID', `目標価格$${target.toFixed(0)}に到達`, settings);
        return { ...currentState };
      }
      if ((currentState.state === 'WATCH_SHORT' || (currentState.state === 'READY' && currentState.surgeEvent.direction === 'up')) && currentPrice <= target) {
        transitionTo('INVALID', `目標価格$${target.toFixed(0)}に到達`, settings);
        return { ...currentState };
      }
    }
  }

  currentState.mfi15m = latestMfi;
  if (mtfStatus) currentState.mtfStatus = mtfStatus;
  if (entrySetup !== undefined) currentState.entrySetup = entrySetup ?? undefined;

  if (mtfStatus) {
    const isWatch = currentState.state === 'WATCH_LONG' || currentState.state === 'WATCH_SHORT';
    if (isWatch && mtfStatus.tf5m.met) {
      transitionTo('READY', `5分足反転確認: ${mtfStatus.tf5m.description}`, settings);
      currentState.readyAt = Date.now();
      currentState.mtfStatus = mtfStatus;
    }

    if (currentState.state === 'READY') {
      if (!mtfStatus.tf5m.met) {
        const watchState = currentState.surgeEvent?.direction === 'down' ? 'WATCH_LONG' : 'WATCH_SHORT';
        transitionTo(watchState as MfiState, '5分足条件崩壊 → WATCH復帰', settings);
        currentState.mtfStatus = mtfStatus;
      } else if (mtfStatus.tf1m.met && entrySetup) {
        if (entrySetup.prValid) {
          transitionTo('ENTRY_CANDIDATE', `1分足構造確認 + PR${entrySetup.pr.toFixed(2)}: E$${entrySetup.entryPrice.toFixed(0)} T$${entrySetup.targetPrice.toFixed(0)} S$${entrySetup.stopLoss.toFixed(0)}`, settings);
          currentState.candidateAt = Date.now();
          currentState.entrySetup = entrySetup;
          currentState.mtfStatus = mtfStatus;
          candidateNotified = false;
        } else {
          currentState.entrySetup = entrySetup;
        }
      }
    }

    if (currentState.state === 'ENTRY_CANDIDATE') {
      if (!mtfStatus.tf5m.met || !mtfStatus.tf1m.met) {
        transitionTo('INVALID', '候補後に条件崩壊', settings);
      }
    }
  }

  return { ...currentState };
}

let candidateNotified = false;

export function shouldNotifyCandidate(): boolean {
  if (currentState.state === 'ENTRY_CANDIDATE' && !candidateNotified) {
    candidateNotified = true;
    return true;
  }
  return false;
}

/**
 * WATCH/READY状態からWAITに戻す（手動リセット）。
 */
export function dismissState(settings: MfiSettings = DEFAULT_MFI_SETTINGS): void {
  if (currentState.state !== 'WAIT') {
    transitionTo('WAIT', '手動リセット', settings);
  }
}

function transitionTo(
  newState: MfiState,
  reason: string,
  settings: MfiSettings,
): void {
  const prevState = currentState.state;
  const eventType = newState === 'EXPIRED' ? 'expired' as const
    : newState === 'INVALID' ? 'invalidated' as const
    : 'state_change' as const;

  addLogEntry({
    eventType,
    surgeEventId: currentState.surgeEvent?.id,
    fromState: prevState,
    toState: newState,
    reason,
    settings,
  });

  if (newState === 'WAIT' || newState === 'EXPIRED' || newState === 'INVALID') {
    currentState = {
      state: newState === 'WAIT' ? 'WAIT' : newState,
      surgeEvent: newState === 'WAIT' ? null : currentState.surgeEvent,
      mfi15m: currentState.mfi15m,
      enteredAt: Date.now(),
      expiresAt: null,
      invalidReason: reason,
    };
  } else {
    currentState = { ...currentState, state: newState };
  }
}
