import {
  MfiState, MfiStateEntry, MfiEventLogEntry,
  SurgeEvent, MfiSettings, DEFAULT_MFI_SETTINGS,
  MtfStatus, EntrySetup,
} from './mfi-types';
import { checkMfiOverheat } from './mfi-surge-detector';
import { saveState, loadState, clearState, markNotified, isNotified } from './mfi-state-store';

const MAX_LOG_ENTRIES = 200;

let eventLog: MfiEventLogEntry[] = [];
let currentState: MfiStateEntry = {
  state: 'WAIT',
  surgeEvent: null,
  mfi15m: null,
  enteredAt: Date.now(),
  expiresAt: null,
};
let initialized = false;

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
 * コールドスタート時にRedisから状態を復元する。
 */
export async function ensureInitialized(): Promise<void> {
  if (initialized) return;
  initialized = true;
  const saved = await loadState();
  if (saved) {
    // 期限切れチェック
    if (saved.expiresAt && Date.now() > saved.expiresAt) {
      currentState = { state: 'WAIT', surgeEvent: null, mfi15m: null, enteredAt: Date.now(), expiresAt: null, invalidReason: '期限切れ（復元時）' };
    } else {
      currentState = saved;
    }
  }
}

export function getCurrentState(): MfiStateEntry {
  return { ...currentState };
}

export function getEventLog(): MfiEventLogEntry[] {
  return [...eventLog];
}

export async function resetState(): Promise<void> {
  currentState = {
    state: 'WAIT',
    surgeEvent: null,
    mfi15m: null,
    enteredAt: Date.now(),
    expiresAt: null,
  };
  eventLog = [];
  await clearState();
}

export function dismissState(settings: MfiSettings = DEFAULT_MFI_SETTINGS): void {
  if (currentState.state !== 'WAIT') {
    transitionTo('WAIT', '手動リセット', settings);
  }
}

/**
 * 急変イベントを処理する。
 * MFI判定は分離 — 急変は記録するが、MFI条件は別途 evaluateMfiCondition で判定。
 */
export async function processSurgeEvent(
  surge: SurgeEvent,
  settings: MfiSettings = DEFAULT_MFI_SETTINGS,
): Promise<MfiStateEntry> {
  addLogEntry({
    eventType: 'surge_detected',
    surgeEventId: surge.id,
    mfiValue: surge.mfiAtDetection,
    price: surge.candle.close,
    reason: `急変検出: ${surge.direction === 'up' ? '急騰' : '急落'} $${surge.surgeWidth.toFixed(0)}, MFI=${surge.mfiAtDetection?.toFixed(1) ?? '不明'}`,
    settings,
  });

  // 急変は記録するが、MFI条件判定はevaluateMfiConditionに委譲
  // 逆方向イベントで既存のWATCHを無効化
  if (currentState.state !== 'WAIT' && currentState.surgeEvent) {
    if (currentState.surgeEvent.direction !== surge.direction) {
      transitionTo('INVALID', '逆方向イベント成立', settings);
    }
  }

  return { ...currentState };
}

/**
 * 急変検知とMFI判定の分離: 毎回のポーリングで呼ばれる。
 * 有効期限内の急変があり、現在のMFIが過熱域ならWATCHに遷移。
 */
export async function evaluateMfiCondition(
  recentSurges: SurgeEvent[],
  currentMfi: number | null,
  currentPrice: number,
  settings: MfiSettings = DEFAULT_MFI_SETTINGS,
): Promise<MfiStateEntry> {
  if (currentState.state !== 'WAIT') return { ...currentState };

  const now = Date.now();
  const windowMs = settings.watchTimeoutMinutes * 60 * 1000;

  // 有効期限内の急変を探し、現在のMFIが過熱域か判定
  for (const surge of recentSurges) {
    if (now - surge.candleOpenTime > windowMs) continue;

    const isOverheated = checkMfiOverheat(currentMfi, surge.direction, settings);
    if (!isOverheated) continue;

    // 目標価格に既に到達していないか確認
    if (surge.direction === 'down' && currentPrice >= surge.basePrice) continue;
    if (surge.direction === 'up' && currentPrice <= surge.basePrice) continue;

    const targetState: MfiState = surge.direction === 'down' ? 'WATCH_LONG' : 'WATCH_SHORT';
    const prevState = currentState.state;

    currentState = {
      state: targetState,
      surgeEvent: surge,
      mfi15m: currentMfi,
      enteredAt: now,
      expiresAt: surge.candleOpenTime + windowMs,
    };

    addLogEntry({
      eventType: 'state_change',
      surgeEventId: surge.id,
      fromState: prevState,
      toState: targetState,
      mfiValue: currentMfi,
      price: currentPrice,
      reason: `${targetState}開始: 急変幅$${surge.surgeWidth.toFixed(0)}, MFI=${currentMfi?.toFixed(1)}, 目標$${surge.basePrice.toFixed(0)}`,
      settings,
    });

    await saveState(currentState);
    break;
  }

  return { ...currentState };
}

/**
 * 定期的なチェックで状態を更新する。
 */
export async function tickState(
  currentPrice: number,
  latestMfi: number | null,
  settings: MfiSettings = DEFAULT_MFI_SETTINGS,
  mtfStatus?: MtfStatus,
  entrySetup?: EntrySetup | null,
): Promise<MfiStateEntry> {
  if (currentState.state === 'WAIT' || currentState.state === 'INVALID' || currentState.state === 'EXPIRED') {
    // INVALID/EXPIREDは自動的にWAITに戻す
    if (currentState.state === 'INVALID' || currentState.state === 'EXPIRED') {
      currentState = { state: 'WAIT', surgeEvent: null, mfi15m: latestMfi, enteredAt: Date.now(), expiresAt: null };
      await saveState(currentState);
    }
    return { ...currentState };
  }

  if (currentState.expiresAt && Date.now() > currentState.expiresAt) {
    transitionTo('EXPIRED', '監視期限超過', settings);
    await saveState(currentState);
    return { ...currentState };
  }

  if (currentState.surgeEvent) {
    const target = currentState.surgeEvent.basePrice;
    const isWatchOrReady = currentState.state === 'WATCH_LONG' || currentState.state === 'WATCH_SHORT' || currentState.state === 'READY';
    if (isWatchOrReady) {
      const isLong = currentState.surgeEvent.direction === 'down';
      if (isLong && currentPrice >= target) {
        transitionTo('INVALID', `目標価格$${target.toFixed(0)}に到達`, settings);
        await saveState(currentState);
        return { ...currentState };
      }
      if (!isLong && currentPrice <= target) {
        transitionTo('INVALID', `目標価格$${target.toFixed(0)}に到達`, settings);
        await saveState(currentState);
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

  await saveState(currentState);
  return { ...currentState };
}

/**
 * ENTRY_CANDIDATE通知が必要か判定する（重複防止付き）。
 */
export async function shouldNotifyCandidate(): Promise<boolean> {
  if (currentState.state !== 'ENTRY_CANDIDATE' || !currentState.surgeEvent) return false;
  const alreadyNotified = await isNotified(currentState.surgeEvent.id);
  if (alreadyNotified) return false;
  await markNotified(currentState.surgeEvent.id);
  return true;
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
