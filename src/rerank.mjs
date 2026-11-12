const fallback = (candidates, failure) => ({ matches: candidates, mode: 'main', ...(failure ? { failure } : {}) });
class RerankFailure extends Error { constructor(code) { super(code); this.code = code; } }

/** Only compact public catalog entries are accepted here, never schemas or history. */
export class RerankClient {
  constructor({ getSettings, resolveKey = async () => undefined, fetchImpl = fetch, now = () => new Date().toISOString() }) {
    Object.assign(this, { getSettings, resolveKey, fetchImpl, now });
    this.status = { mode: 'main' };
  }
  async rank({ query, candidates, limit = 12, signal, config, force = false }) {
    signal?.throwIfAborted();
    const settings = config ?? this.getSettings().rerank;
    if ((!settings.enabled && !force) || !query || candidates.length === 0) return fallback(candidates);
    if (!settings.endpoint || !settings.model) return this.fail(candidates, 'missing_configuration');
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new Error('timeout')), settings.timeoutMs ?? 3000);
    const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    try {
      const key = await this.resolveKey();
      signal?.throwIfAborted();
      combined.throwIfAborted();
      const response = await this.fetchImpl(settings.endpoint, {
        method: 'POST', redirect: 'error', signal: combined,
        headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({ model: settings.model, query, documents: candidates.map(c => `${c.name}: ${c.description ?? ''}${c.group ? ` [${c.group}]` : ''}`), top_n: Math.min(limit, candidates.length) }),
      });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new RerankFailure(`http_${response.status}`); }
      const reader = response.body?.getReader();
      let body = '', bytes = 0;
      if (!reader) throw new RerankFailure('invalid_response');
      const decoder = new TextDecoder();
      try {
        for (;;) {
          combined.throwIfAborted();
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > 1024 * 1024) throw new RerankFailure('invalid_response');
          body += decoder.decode(part.value, { stream: true });
        }
        body += decoder.decode();
      } finally { await reader.cancel().catch(() => {}); }
      signal?.throwIfAborted();
      let data;
      try { data = JSON.parse(body); } catch { throw new RerankFailure('invalid_response'); }
      if (!Array.isArray(data?.results) || data.results.length === 0) throw new RerankFailure('invalid_response');
      const seen = new Set();
      for (const hit of data.results) {
        if (!hit || !Number.isSafeInteger(hit.index) || hit.index < 0 || hit.index >= candidates.length || seen.has(hit.index) || typeof hit.relevance_score !== 'number' || !Number.isFinite(hit.relevance_score)) throw new RerankFailure('invalid_response');
        seen.add(hit.index);
      }
      const matches = [...data.results].sort((a, b) => b.relevance_score - a.relevance_score || a.index - b.index).slice(0, limit).map(hit => candidates[hit.index]);
      this.status = { mode: 'rerank', lastCheckedAt: this.now() };
      return { matches, mode: 'rerank' };
    } catch (error) {
      signal?.throwIfAborted();
      return this.fail(candidates, timeout.signal.aborted ? 'timeout' : error instanceof RerankFailure ? error.code : 'network_error');
    } finally { clearTimeout(timer); }
  }
  fail(candidates, code) {
    this.status = { mode: 'main', lastFailure: code, lastCheckedAt: this.now() };
    return fallback(candidates, code);
  }
}
