/* ============================================================
 * core/store.js — 单一数据源 + 原子化修改
 *
 * 所有对 IR 的修改必须经过 store.apply(ops) 或 store.tx(fn)：
 *  - ops 是 JSON-Patch 风格的原子操作（add/remove/replace）
 *  - 每次提交产生一条历史记录 → 撤销/重做
 *  - 订阅者收到 {ir, label, ops} → UI 响应式刷新
 *
 * 运行时状态（仿真中的设备 state，如 LED 亮灭、电池 SOC）
 * 不进 IR、不进撤销历史 —— 由 runtime Map 单独管理。
 * 这保证「撤销」只撤销设计决策，不会撤销一次按键仿真。
 * ============================================================ */

import { createProject, validateIR } from './ir.js';

const MAX_HISTORY = 100;

class Store {
  constructor() {
    this.ir = createProject();
    this.undoStack = [];
    this.redoStack = [];
    this.listeners = new Set();
    /** 运行时状态：entityId -> state 对象（仿真专用，不可序列化进 IR） */
    this.runtime = new Map();
  }

  get() { return this.ir; }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify(label, ops = []) {
    this.ir.meta.updatedAt = new Date().toISOString();
    for (const fn of this.listeners) fn({ ir: this.ir, label, ops });
  }

  /* ---------- 路径解析：'/modules/hardware/devices/3/props/pin' ---------- */
  _resolve(path) {
    const parts = path.split('/').filter(Boolean).map(p => (String(+p) === p ? +p : p));
    const key = parts.pop();
    let parent = this.ir;
    for (const p of parts) {
      if (parent == null) throw new Error(`路径不存在: ${path}`);
      parent = parent[p];
    }
    return { parent, key };
  }

  /**
   * 原子化修改入口。
   * ops: [{op:'add'|'remove'|'replace', path, value?}]
   *  - add 到数组：path 末段为下标或 '-'（追加）
   *  - remove/replace：path 指向现有位置
   * 整组 ops 是一个撤销单元。
   */
  apply(ops, label = '修改') {
    const snapshot = JSON.stringify(this.ir);
    try {
      for (const o of ops) {
        const { parent, key } = this._resolve(o.path);
        if (o.op === 'add') {
          if (Array.isArray(parent)) parent.splice(key === '-' ? parent.length : key, 0, o.value);
          else parent[key] = o.value;
        } else if (o.op === 'remove') {
          if (Array.isArray(parent)) parent.splice(key, 1);
          else delete parent[key];
        } else if (o.op === 'replace') {
          parent[key] = o.value;
        } else {
          throw new Error(`未知 op: ${o.op}`);
        }
      }
    } catch (e) {
      this.ir = JSON.parse(snapshot); // 任一 op 失败则整组回滚
      throw e;
    }
    this.undoStack.push({ snapshot, label });
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this._notify(label, ops);
  }

  /** 事务：在回调里直接改草稿，提交为一个撤销单元（适合生成器落库等大批量修改） */
  tx(fn, label = '批量修改') {
    const snapshot = JSON.stringify(this.ir);
    const draft = JSON.parse(snapshot);
    fn(draft);
    const errors = validateIR(draft);
    if (errors.length) throw new Error('IR 校验失败: ' + errors.join('; '));
    this.undoStack.push({ snapshot, label });
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.ir = draft;
    this._notify(label);
  }

  undo() {
    const rec = this.undoStack.pop();
    if (!rec) return false;
    this.redoStack.push({ snapshot: JSON.stringify(this.ir), label: rec.label });
    this.ir = JSON.parse(rec.snapshot);
    this._notify(`撤销: ${rec.label}`);
    return true;
  }

  redo() {
    const rec = this.redoStack.pop();
    if (!rec) return false;
    this.undoStack.push({ snapshot: JSON.stringify(this.ir), label: rec.label });
    this.ir = JSON.parse(rec.snapshot);
    this._notify(`重做: ${rec.label}`);
    return true;
  }

  /** 整体替换（加载存档 / 新建工程） */
  load(ir, label = '加载工程') {
    const errors = validateIR(ir);
    if (errors.length) throw new Error('存档校验失败: ' + errors.join('; '));
    this.ir = ir;
    this.undoStack = [];
    this.redoStack = [];
    this.runtime.clear();
    this._notify(label);
  }

  /** 清空撤销/重做历史（初始种子工程后调用，避免"撤销到空白"） */
  clearHistory() {
    this.undoStack = [];
    this.redoStack = [];
  }

  reset(name) {
    this.ir = createProject(name);
    this.undoStack = [];
    this.redoStack = [];
    this.runtime.clear();
    this._notify('新建工程');
  }

  /* ---------- 运行时状态（仿真） ---------- */

  /** 取实体运行时状态；首次访问时从组件定义的 defaultState 初始化 */
  stateOf(id, defaults = {}) {
    if (!this.runtime.has(id)) this.runtime.set(id, JSON.parse(JSON.stringify(defaults)));
    return this.runtime.get(id);
  }

  resetRuntime() { this.runtime.clear(); }
}

/** 全局单例 —— UI/引擎/管线共享同一份数据 */
export const store = new Store();
