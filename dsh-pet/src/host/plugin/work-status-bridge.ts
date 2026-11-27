/**
 * 工作状态联动：把 store 里的活动状态按 5s 间隔压扁后写进轮询快照。
 *
 * 不监听会话事件（归会话监听器），不渲染气泡。
 * 依赖由 apply 显式传入（见输入类型），模块内不读全局、不建单例。
 * @module dsh-pet/src/host/plugin/work-status-bridge
 */
import type { HostSetup } from './setup.ts';

/** 工作状态桥的输入：轮询快照、工作状态 store，以及判定「外部槽」用的哨兵会话 id。 */
export type WorkStatusBridgeInput = Pick<HostSetup, 'state' | 'workStatus' | 'EXTERNAL_WORK_SESSION'>;

/** 终态外部工作状态的自动清理延迟（ms）：10s 后与气泡收起同步清空外部槽，避免残留高优先级终态。 */
const EXTERNAL_TERMINAL_KEEP_MS = 10_000;

/**
 * 创建工作状态桥。
 */
export function createWorkStatusBridge(deps: WorkStatusBridgeInput) {
  const { state, workStatus, EXTERNAL_WORK_SESSION } = deps;
  // 工作状态快照写进 S：内容真的变了才写（每次写都推进 counter，前端据此重播档位动画）。
  // 只压「距上次写入不足 WORK_STATE_GAP_MS 的 working → result」——工具秒回时会来回切十几次，
  // 每切一次前端就把片段从第 0 帧重播；反向不压（开工迟到比多换一次片更糟），终态不压。
  const WORK_STATE_GAP_MS = 5000;

  let publishedWork = '\u0000';

  let publishedState: string | null = null;

  let publishedWorkAt = 0;

  let workFlushTimer: ReturnType<typeof setTimeout> | null = null;

  /** 外部写入附带的可跳转会话 id（如 T3 Code 的 t3:<envId>::<threadId>）；null 表示气泡不可点。 */
  let externalSessionId: string | null = null;

  /** 外部终态（success / error）10s 自动清槽定时器。 */
  let externalTerminalTimer: ReturnType<typeof setTimeout> | null = null;

  const setExternalSessionId = (sessionId: string | null): void => {
    externalSessionId = sessionId;
  };

  const getExternalSessionId = (): string | null => externalSessionId;

  const cancelExternalTerminalCleanup = (): void => {
    if (externalTerminalTimer !== null) {
      clearTimeout(externalTerminalTimer);
      externalTerminalTimer = null;
    }
  };

  const publishWorkStatus = (): void => {
    const snap = workStatus.snapshot();
    // 外部槽若有绑定 externalSessionId（如 T3 Code 传入），透传给前端使气泡可点击；否则写 null。
    const sessionId =
      snap.sessionId === null ? null : snap.sessionId === EXTERNAL_WORK_SESSION ? externalSessionId : snap.sessionId;
    // 会话也算内容：同档同文案换了会话，页面必须知道，否则点气泡会跳到上一条会话。
    const key = String(snap.state) + '\u0000' + String(snap.task) + '\u0000' + String(sessionId ?? '');
    if (key === publishedWork) return;
    // 抖动判定：只压 working → result 这一个方向（同档只换文案不算抖动，照常立即写；
    // 反向 result → working 立即写）
    const busyFlip = publishedState === 'working' && snap.state === 'result';
    const wait = WORK_STATE_GAP_MS - (Date.now() - publishedWorkAt);
    if (busyFlip && wait > 0) {
      // 整条不写（档位与文案一起压住）：到点再取最新快照补写
      // （不要在这里缓存 snap——期间可能又变了）
      workFlushTimer ??= setTimeout(() => {
        workFlushTimer = null;
        publishWorkStatus();
      }, wait);
      return;
    }
    if (workFlushTimer !== null) {
      clearTimeout(workFlushTimer);
      workFlushTimer = null;
    }
    publishedWork = key;
    publishedState = snap.state;
    publishedWorkAt = Date.now();
    state.writeSection('workStatus', { state: snap.state, task: snap.task, sessionId });
  };

  const scheduleExternalTerminalCleanup = (timeoutMs = EXTERNAL_TERMINAL_KEEP_MS): void => {
    cancelExternalTerminalCleanup();
    externalTerminalTimer = setTimeout(() => {
      externalTerminalTimer = null;
      const externalState = workStatus.stateOf(EXTERNAL_WORK_SESSION);
      if (externalState === 'success' || externalState === 'error') {
        externalSessionId = null;
        if (workStatus.clear(EXTERNAL_WORK_SESSION)) publishWorkStatus();
      }
    }, timeoutMs);
  };

  /** 停掉挂起的补写定时器（插件卸载时调用）。 */
  const stopWorkStatusFlush = (): void => {
    if (workFlushTimer !== null) {
      clearTimeout(workFlushTimer);
      workFlushTimer = null;
    }
    cancelExternalTerminalCleanup();
  };
  return {
    publishWorkStatus,
    stopWorkStatusFlush,
    setExternalSessionId,
    getExternalSessionId,
    cancelExternalTerminalCleanup,
    scheduleExternalTerminalCleanup,
  };
}
/** 工作状态桥的产出（供下游工厂按需 Pick）。 */
export type WorkStatusBridge = ReturnType<typeof createWorkStatusBridge>;
