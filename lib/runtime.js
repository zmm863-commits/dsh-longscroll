/**
 * 进程内共享桥：host 平面的插件实例与「preset 内 engine-only 实例」之间唯一的
 * 通信通道。preset 的压缩组是隔离域（compaction 服务各有一份），但两边在同一个
 * 进程里加载的是同一份模块——把监听器挂在 globalThis 的符号键上，host 只注册一次
 * 遥测接收器，preset 实例的换窗/拒绝事件就能写进同一份 engine-state 与审计账本。
 *
 * 只放轻量通知，不放服务对象；任何监听器异常都被吞掉，观测绝不影响换窗路径。
 * @module dsh-longscroll/runtime
 */
const KEY = Symbol.for('dsh-longscroll.runtime.v1')

/** 取得（必要时创建）进程级桥对象。 */
export function runtimeBridge() {
  if (globalThis[KEY] === undefined) {
    globalThis[KEY] = { listeners: new Set() }
  }
  return globalThis[KEY]
}

/**
 * 订阅来自任意实例的运行时事件；返回取消订阅函数。
 * @param {(event: {kind: string, info?: any}) => void} listener
 * @returns {() => void}
 */
export function subscribeRuntime(listener) {
  const bridge = runtimeBridge()
  bridge.listeners.add(listener)
  return () => {
    bridge.listeners.delete(listener)
  }
}

/** 广播运行时事件（无监听器时是 no-op）。 */
export function emitRuntime(event) {
  let listeners
  try {
    listeners = [...runtimeBridge().listeners]
  } catch {
    return
  }
  for (const listener of listeners) {
    try {
      listener(event)
    } catch { /* telemetry must never break a rollover */ }
  }
}

/** 测试或 HMR 清理用：丢弃全部订阅者（仅测试调用）。 */
export function __resetRuntimeBridgeForTests() {
  try {
    runtimeBridge().listeners.clear()
  } catch { /* ignore */ }
}
