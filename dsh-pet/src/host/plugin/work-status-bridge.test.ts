import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { PollStateStore } from '../state.ts';
import { WorkStatusStore } from '../work-status.ts';
import { createWorkStatusBridge } from './work-status-bridge.ts';

describe('createWorkStatusBridge —— 外部 sessionId 透传与终态清理', () => {
  test('外部槽透传配置的 sessionId，普通内部无配置时为 null', () => {
    const state = new PollStateStore();
    const workStatus = new WorkStatusStore();
    const bridge = createWorkStatusBridge({
      state,
      workStatus,
      EXTERNAL_WORK_SESSION: 'api',
    });

    bridge.setExternalSessionId('t3:env-1::thread-1');
    workStatus.setState('api', 'working', 1);
    workStatus.setTask('api', '正在修改 index.ts');
    bridge.publishWorkStatus();

    assert.deepEqual(state.read().sections.workStatus.data, {
      state: 'working',
      task: '正在修改 index.ts',
      sessionId: 't3:env-1::thread-1',
    });

    bridge.setExternalSessionId(null);
    bridge.publishWorkStatus();
    assert.deepEqual(state.read().sections.workStatus.data, {
      state: 'working',
      task: '正在修改 index.ts',
      sessionId: null,
    });
    bridge.stopWorkStatusFlush();
  });

  test('scheduleExternalTerminalCleanup 到期清空外部终态与 sessionId；stopWorkStatusFlush 可取消', async () => {
    const state = new PollStateStore();
    const workStatus = new WorkStatusStore();
    const bridge = createWorkStatusBridge({
      state,
      workStatus,
      EXTERNAL_WORK_SESSION: 'api',
    });

    bridge.setExternalSessionId('t3:env-1::thread-2');
    workStatus.setState('api', 'success', 1);
    bridge.publishWorkStatus();
    bridge.scheduleExternalTerminalCleanup(25);

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(workStatus.has('api'), false);
    assert.equal(bridge.getExternalSessionId(), null);
    assert.deepEqual(state.read().sections.workStatus.data, {
      state: null,
      task: null,
      sessionId: null,
    });

    bridge.setExternalSessionId('t3:env-1::thread-3');
    workStatus.setState('api', 'error', 2);
    bridge.publishWorkStatus();
    bridge.scheduleExternalTerminalCleanup(25);
    bridge.stopWorkStatusFlush();

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(workStatus.stateOf('api'), 'error');
    assert.equal(bridge.getExternalSessionId(), 't3:env-1::thread-3');
  });
});
