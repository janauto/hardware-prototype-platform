/* ============================================================
 * domain/library-index.js — 元器件库检索索引
 *
 * 统一的「文本 → 组件」检索层。规则生成器解析 PRD 时通过它匹配组件，
 * 未来的「元器件库向量化一键填充」也从这里接入。
 *
 * 双通道设计：
 *   1. 词法通道（内置）：基于 components.js 的 meta.aliases 匹配
 *   2. 向量通道（预留）：setEmbeddingBackend() 注入实现后自动启用，
 *      与词法结果加权融合（hybrid search）
 *
 * EmbeddingBackend 契约（实现它即可接入任意向量化服务）：
 *   {
 *     id: string,
 *     async embed(texts: string[]): Promise<number[][]>  // 返回归一化向量
 *   }
 * 接入示例见 AGENT.md「接入元器件库 Embedding」。
 *
 * 真实器件通道（切面②的另一半，已接 compdb）：
 *   PartsBackend 契约：{ id: string, async searchParts(query, {limit}) → ComponentSummary[] }
 *   词法/向量通道检索的是**平台组件类型**（往画布摆什么），
 *   parts 通道检索的是**真实器件**（BOM 里买什么）——两个层次，互不替代。
 *   消费方：llm.js 的 search_parts 工具、未来的属性面板实料候选。
 * ============================================================ */

import { CATALOG, PLATFORMS } from './components.js';

let embeddingBackend = null;
let vectorIndex = null; // [{type, vector}]
let partsBackend = null;

/** 组件被向量化的语料：name + desc + aliases + tags */
export function corpusOf(type) {
  const def = CATALOG[type];
  if (!def) return '';
  const m = def.meta || {};
  return [def.name, m.desc, ...(m.aliases || []), ...(m.tags || []), ...(m.realParts || [])]
    .filter(Boolean).join(' ');
}

/** 注入向量化后端；传 null 卸载。注入后 search() 自动变为混合检索 */
export async function setEmbeddingBackend(backend) {
  embeddingBackend = backend;
  vectorIndex = null;
  if (!backend) return;
  const types = Object.keys(CATALOG);
  const vectors = await backend.embed(types.map(corpusOf));
  vectorIndex = types.map((type, i) => ({ type, vector: vectors[i] }));
}

export function hasEmbedding() { return !!embeddingBackend; }

/** 注入真实器件检索后端（compdb 等）；传 null 卸载 */
export function setPartsBackend(backend) { partsBackend = backend; }
export function getPartsBackend() { return partsBackend; }

/** 检索真实器件（无后端时返回 null，调用方自行降级） */
export async function searchParts(query, { limit = 5 } = {}) {
  if (!partsBackend) return null;
  return partsBackend.searchParts(query, { limit });
}

function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot; // 假定已归一化
}

/* ---------- 词法通道 ---------- */

/** 在一段文本中找出所有被提及的硬件组件类型。返回 [{type, matchedOn, count}] */
export function lexicalScan(text) {
  const lower = text.toLowerCase();
  const hits = [];
  for (const [type, def] of Object.entries(CATALOG)) {
    if (def.kind !== 'hardware') continue;
    const aliases = def.meta?.aliases || [];
    let count = 0;
    let matchedOn = null;
    for (const alias of aliases) {
      const a = alias.toLowerCase();
      let idx = 0, n = 0;
      while ((idx = lower.indexOf(a, idx)) !== -1) { n++; idx += a.length; }
      if (n > 0 && !matchedOn) matchedOn = alias;
      count += n;
    }
    if (count > 0) hits.push({ type, matchedOn, count: Math.min(count, 4) });
  }
  return hits;
}

/** 检测文本提及的上位机平台，返回 ['ios','android','miniapp'] 子集 */
export function scanPlatforms(text) {
  const lower = text.toLowerCase();
  const found = [];
  for (const [style, p] of Object.entries(PLATFORMS)) {
    if ((p.aliases || []).some(a => lower.includes(a.toLowerCase()))) found.push(style);
  }
  // 泛化词兜底：提到远程/App 但没写明平台时默认 iOS
  if (!found.length && /手机|app|应用|蓝牙|wifi|远程|推送|上位机/i.test(text)) found.push('ios');
  return [...new Set(found)];
}

/* ---------- 统一检索入口 ---------- */

/**
 * 语义检索组件：query 是一句话（如「监测电池温度防止过热」）。
 * 词法命中 + （若有）向量相似度融合，返回按分数排序的 [{type, score, via}]。
 * 这就是未来「一键填充」的核心：PRD 的每条需求 → search() → 自动摆放组件。
 */
export async function search(query, { k = 5 } = {}) {
  const scores = new Map(); // type -> {score, via}
  for (const h of lexicalScan(query)) {
    scores.set(h.type, { score: 1 + 0.1 * h.count, via: `词法:${h.matchedOn}` });
  }
  if (embeddingBackend && vectorIndex) {
    const [qv] = await embeddingBackend.embed([query]);
    for (const { type, vector } of vectorIndex) {
      const sim = cosine(qv, vector);
      if (sim < 0.3) continue;
      const prev = scores.get(type);
      if (prev) prev.score += sim; // 双通道命中加权
      else scores.set(type, { score: sim, via: `向量:${sim.toFixed(2)}` });
    }
  }
  return [...scores.entries()]
    .map(([type, v]) => ({ type, ...v }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}
