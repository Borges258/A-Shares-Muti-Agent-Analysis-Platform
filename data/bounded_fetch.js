const SOURCE_HOSTS = new Set(["np-anotice-stock.eastmoney.com", "datacenter.eastmoney.com", "search-api-web.eastmoney.com", "feed.mix.sina.com.cn", "query.sse.com.cn", "www.szse.cn", "www.bse.cn", "www.cninfo.com.cn"]);
class CollectionError extends Error { constructor(code) { super(code); this.name = "CollectionError"; this.code = code; } }
function safePublicUrl(value) {
  try {
    const u = new URL(value);
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || !u.hostname.includes(".") || /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(u.hostname) || /[\[\]:]/u.test(u.hostname) || /^\d+(?:\.\d+)*$/u.test(u.hostname)) return null;
    u.hash = ""; return u.href;
  } catch { return null; }
}
function createBoundedFetch({ config, fetchImpl = globalThis.fetch, hosts = SOURCE_HOSTS }) {
  let calls = 0;
  const fetch = async (value, options = {}) => {
    if (!config.networkEnabled) throw new CollectionError("COLLECTION_NETWORK_DISABLED");
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || !hosts.has(url.hostname) || (url.port && url.port !== "443")) throw new CollectionError("COLLECTION_SOURCE_DENIED");
    if (calls >= config.maxRequests) throw new CollectionError("COLLECTION_REQUEST_LIMIT");
    calls++;
    const controller = new AbortController();
    const upstreamAbort = () => controller.abort();
    options.signal?.addEventListener("abort", upstreamAbort, { once: true });
    if (options.signal?.aborted) controller.abort();
    let timer;
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new CollectionError("COLLECTION_TIMEOUT")); }, config.timeoutMs); });
    try {
      return await Promise.race([deadline, (async () => {
        const response = await fetchImpl(url.href, { ...options, redirect: "error", signal: controller.signal });
        const length = Number(response.headers?.get("content-length"));
        if (length > config.maxResponseBytes) { await response.body?.cancel(); throw new CollectionError("COLLECTION_RESPONSE_LIMIT"); }
        if (!response.ok) { await response.body?.cancel(); throw new CollectionError("COLLECTION_SOURCE_FAILED"); }
        if (!response.body?.getReader) throw new CollectionError("COLLECTION_INVALID_RESPONSE");
        const reader = response.body.getReader(); let size = 0; const chunks = [];
        try {
          while (true) {
            const { value: bytes, done } = await reader.read(); if (done) break;
            size += bytes.byteLength;
            if (size > config.maxResponseBytes) { controller.abort(); await reader.cancel(); throw new CollectionError("COLLECTION_RESPONSE_LIMIT"); }
            chunks.push(Buffer.from(bytes));
          }
        } finally { reader.releaseLock(); }
        return new Response(Buffer.concat(chunks), { status: response.status, headers: response.headers });
      })()]);
    } catch (error) { throw error instanceof CollectionError ? error : new CollectionError("COLLECTION_SOURCE_FAILED"); }
    finally { clearTimeout(timer); options.signal?.removeEventListener("abort", upstreamAbort); }
  };
  return { fetch, calls: () => calls };
}
export { CollectionError, SOURCE_HOSTS, safePublicUrl, createBoundedFetch };
