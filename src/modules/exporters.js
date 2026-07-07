/* ============================================================
 * modules/exporters.js — 模块化导出
 *
 * 每个模块都能独立导出 JSON（原子交付物），也支持整工程存档/回载。
 * 导出物 schema 均带 `schema` 与 `version` 字段，便于下游工具识别。
 * ============================================================ */

import { IR_VERSION } from '../core/ir.js';
import { getDef } from '../domain/components.js';
import { generateFirmware } from '../gen/firmware.js';

const stamp = () => new Date().toISOString();
const wrap = (schema, payload) => ({ schema: `proto-sim/${schema}`, version: IR_VERSION, generatedAt: stamp(), ...payload });

/** 状态机 JSON（设备+事件转移的完整描述，可投喂 LLM 生成 TRD/其他平台代码） */
export function exportStateMachine(ir) {
  const entities = [...ir.modules.hardware.devices, ...ir.modules.app.widgets];
  return wrap('statemachine', {
    devices: entities.map(e => {
      const def = getDef(e.type);
      return {
        id: e.id, type: e.type, role: def?.category,
        location: ir.modules.app.widgets.includes(e) ? `mobile:${ir.modules.app.platform}` : 'hardware',
        props: e.props,
        emits: def?.events || [],
        accepts: Object.keys(def?.actions || {}),
        rationale: e.origin?.rationale || undefined,
      };
    }),
    transitions: ir.modules.logic.bindings.map(b => ({
      on: { device: b.from, event: b.event },
      ...(b.condition ? { when: b.condition } : {}),
      do: { device: b.to, action: b.action, ...(b.arg ? { arg: b.arg } : {}), ...(b.transform ? { transform: b.transform } : {}) },
    })),
  });
}

/** 各模块导出器：id → { name, build(ir) → {filename, data} } */
export const EXPORTERS = {
  hardware: {
    name: '硬件模块', desc: '设备清单（型号/属性/位置/来源需求）',
    build: ir => ({ filename: 'module-hardware.json', data: wrap('hardware', { devices: ir.modules.hardware.devices }) }),
  },
  app: {
    name: 'App 模块', desc: '上位机平台与控件',
    build: ir => ({ filename: 'module-app.json', data: wrap('app', ir.modules.app) }),
  },
  logic: {
    name: '联动模块', desc: '事件→动作规则（含条件保护）',
    build: ir => ({ filename: 'module-logic.json', data: wrap('logic', { bindings: ir.modules.logic.bindings }) }),
  },
  architecture: {
    name: '架构模块', desc: 'BOM + 芯片拓扑 + 选型理由',
    build: ir => ({ filename: 'module-architecture.json', data: wrap('architecture', ir.modules.architecture) }),
  },
  requirements: {
    name: '需求模块', desc: 'PRD 结构化条目（可追溯）',
    build: ir => ({ filename: 'module-requirements.json', data: wrap('requirements', { source: ir.source.prd, requirements: ir.requirements }) }),
  },
  trace: {
    name: '推理链', desc: '生成过程的决策/理由/备选记录',
    build: ir => ({ filename: 'module-trace.json', data: wrap('trace', { trace: ir.trace }) }),
  },
  statemachine: {
    name: '状态机', desc: '设备+事件转移全量描述（可喂给 AI）',
    build: ir => ({ filename: 'module-statemachine.json', data: exportStateMachine(ir) }),
  },
  firmware: {
    name: '固件包', desc: 'AW31N 代码 + 引脚/内存报告',
    build: ir => {
      const fw = generateFirmware(ir);
      return { filename: 'module-firmware.json', data: wrap('firmware', fw) };
    },
  },
  bom_compdb: {
    name: '实料 BOM（compdb）', desc: 'compdb Bom 契约 JSON（JSON 即 YAML，可直接 comp verify / comp bom price）',
    build: ir => {
      const rows = (ir.modules.architecture.bom || []).filter(r => r.compdb?.status === 'resolved');
      return {
        filename: 'bom.compdb.json',
        data: {
          project: ir.meta.name || 'proto-sim',
          generated_at: ir.modules.architecture.compdb?.summary?.at || stamp(),
          ...(rows.length ? {} : { note: '尚未实料化：在「导出」页点「实料化」后 lines 才有内容' }),
          lines: rows.map(r => ({
            role: r.id, ident: r.compdb.ident, mpn: r.compdb.mpn,
            qty: r.compdb.qty || 1, domain: r.compdb.domain || null,
            notes: r.role || null,
          })),
        },
      };
    },
  },
  project: {
    name: '整工程存档', desc: '完整 IR（可重新导入）',
    build: ir => ({ filename: `${(ir.meta.name || 'proto').replace(/\s+/g, '_')}.protosim.json`, data: ir }),
  },
};

export function download(filename, data) {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
