/* ============================================================
 * services/compdb-client.js — compdb MCP 最小客户端（streamable HTTP）
 *
 * 零依赖 fetch 实现，只覆盖本平台需要的子集：
 *   initialize → notifications/initialized → tools/call
 * 服务端：`comp mcp serve --transport http`（默认 http://127.0.0.1:8420/mcp）。
 * 响应兼容 application/json 与 text/event-stream 两种形态。
 * ============================================================ */

const PROTOCOL_VERSION = '2025-06-18';

export class CompdbClient {
  constructor(url) {
    this.url = url;
    this.sessionId = null;
    this._id = 0;
  }

  get connected() { return !!this.sessionId; }

  async _post(body) {
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
    };
    if (this.sessionId) {
      headers['mcp-session-id'] = this.sessionId;
      headers['MCP-Protocol-Version'] = PROTOCOL_VERSION;
    }
    const res = await fetch(this.url, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!res.ok && res.status !== 202) {
      throw new Error(`compdb server HTTP ${res.status}（确认已运行 comp mcp serve --transport http）`);
    }
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    return res;
  }

  /** 解析响应体，返回与请求 id 匹配的 JSON-RPC message */
  async _readMessage(res, id) {
    const ctype = res.headers.get('content-type') || '';
    if (ctype.includes('application/json')) {
      const msg = await res.json();
      return Array.isArray(msg) ? msg.find(m => m.id === id) : msg;
    }
    if (ctype.includes('text/event-stream')) {
      const text = await res.text();
      for (const chunk of text.split('\n\n')) {
        const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
        if (!data) continue;
        const msg = JSON.parse(data);
        if (msg.id === id) return msg;
      }
    }
    return null;
  }

  async _rpc(method, params) {
    const id = ++this._id;
    const res = await this._post({ jsonrpc: '2.0', id, method, params });
    const msg = await this._readMessage(res, id);
    if (!msg) throw new Error(`compdb: ${method} 无响应`);
    if (msg.error) throw new Error(`compdb: ${msg.error.message || JSON.stringify(msg.error)}`);
    return msg.result;
  }

  async connect() {
    if (this.connected) return this;
    const result = await this._rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'proto-sim', version: '2.0' },
    });
    if (!this.sessionId) throw new Error('compdb: 服务端未返回会话（mcp-session-id）');
    await this._post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    this.serverInfo = result.serverInfo;
    return this;
  }

  /** 调用工具并返回结构化数据（fastmcp 把 list 返回包成 {result:[...]}，统一解包） */
  async call(name, args = {}) {
    if (!this.connected) await this.connect();
    const r = await this._rpc('tools/call', { name, arguments: args });
    if (r.isError) {
      const text = (r.content || []).map(c => c.text || '').join('\n');
      throw new Error(`compdb.${name}: ${text || '工具执行失败'}`);
    }
    let data = r.structuredContent;
    if (data === undefined && r.content?.length) {
      const text = r.content.find(c => c.type === 'text')?.text;
      try { data = JSON.parse(text); } catch { data = text; }
    }
    if (data && typeof data === 'object' && !Array.isArray(data)
        && Object.keys(data).length === 1 && 'result' in data) {
      return data.result;
    }
    return data;
  }
}

/** 连通性探测：能列出品类即视为可用，顺带返回品类表（后续映射要用） */
export async function probeCompdb(url) {
  const client = new CompdbClient(url);
  await client.connect();
  const categories = await client.call('list_categories');
  return { client, categories };
}

export const COMPDB_URL_KEY = 'protosim.compdb.url';
export const DEFAULT_COMPDB_URL = 'http://127.0.0.1:8420/mcp';

export function getCompdbUrl() {
  try { return localStorage.getItem(COMPDB_URL_KEY) || DEFAULT_COMPDB_URL; } catch { return DEFAULT_COMPDB_URL; }
}

/**
 * 切面② PartsBackend 实现：真实器件检索走 compdb FTS。
 * 惰性连接 + 连接复用；server 不可达时抛错，由调用方降级（不缓存失败，下次重试）。
 */
export function compdbPartsBackend(url = null) {
  let client = null;
  return {
    id: 'compdb',
    async searchParts(query, { limit = 5 } = {}) {
      if (!client) client = new CompdbClient(url || getCompdbUrl());
      try {
        return await client.call('search_components', { query, limit });
      } catch (e) {
        client = null; // 连接层失败重置，下次调用重新握手
        throw e;
      }
    },
  };
}
