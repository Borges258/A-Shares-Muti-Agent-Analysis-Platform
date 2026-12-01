import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

class ProviderTransportError extends Error {
  constructor(code) { super(code); this.name = "ProviderTransportError"; this.code = code; }
}
// Allowlist only: upstream text, URLs and credentials never become a public error.
function providerErrorCode(error) {
  const code = error?.code;
  if (/^LLM_(?:HTTP_[45]\d\d|TIMEOUT|DNS_FAILED|TLS_FAILED|ADDRESS_BLOCKED|REDIRECT_BLOCKED|RESPONSE_LIMIT|INVALID_RESPONSE|REQUEST_FAILED)$/u.test(code || "")) return code;
  if (["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL"].includes(code)) return "LLM_DNS_FAILED";
  if (/^(?:ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_(?:VERIFY|GET_ISSUER))/u.test(code || "")) return "LLM_TLS_FAILED";
  if (["ETIMEDOUT", "ABORT_ERR"].includes(code) || ["TimeoutError", "AbortError"].includes(error?.name)) return "LLM_TIMEOUT";
  return "LLM_REQUEST_FAILED";
}

function publicAddress(address) {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && [0, 168].includes(b) || a === 198 && [18, 19, 51].includes(b) || a === 203 && b === 0 || a === 100 && b >= 64 && b <= 127);
  }
  // Only global-unicast IPv6, excluding documentation and embedded transition ranges.
  return isIP(address) === 6 && /^[23]/u.test(address) && !/^2001:(?:db8|0:)/iu.test(address) && !/^2002:/iu.test(address);
}
// HTTPS with DNS validation AND address pinning. Never follow a provider redirect with credentials.
async function providerFetch(url, options = {}, { lookupImpl = lookup, requestImpl = https.request, timeoutMs = 10000, maxBytes = 1048576 } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) controller.abort();
  let timer;
  try {
    const work = (async () => {
      const target = new URL(url);
      if (target.protocol !== "https:" || target.username || target.password || target.search || target.hash || target.port && target.port !== "443") throw new ProviderTransportError("LLM_ADDRESS_BLOCKED");
      const addresses = await lookupImpl(target.hostname, { all: true, verbatim: true });
      if (controller.signal.aborted) throw new ProviderTransportError("LLM_TIMEOUT");
      if (!addresses.length || addresses.some((r) => !publicAddress(r.address))) throw new ProviderTransportError("LLM_ADDRESS_BLOCKED");
      return new Promise((resolve, reject) => {
        const request = requestImpl(target, { method: options.method || "GET", headers: options.headers, signal: controller.signal,
          lookup: (_host, opts, callback) => opts?.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family) }, (response) => {
          const chunks = []; let bytes = 0;
          response.on("data", (chunk) => { bytes += chunk.length; if (bytes > maxBytes) { reject(new ProviderTransportError("LLM_RESPONSE_LIMIT")); response.destroy(); request.destroy(); } else chunks.push(chunk); });
          response.on("error", reject);
          response.on("end", () => {
            if (response.statusCode >= 300 && response.statusCode < 400) { reject(new ProviderTransportError("LLM_REDIRECT_BLOCKED")); return; }
            try { resolve(new Response(response.statusCode >= 400 || [204, 205].includes(response.statusCode) ? null : Buffer.concat(chunks), { status: response.statusCode, headers: { "content-type": "application/json" } })); }
            catch (error) { reject(error); }
          });
        });
        request.on("error", reject); request.end(options.body);
      });
    })();
    return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => { reject(new ProviderTransportError("LLM_TIMEOUT")); controller.abort(); }, timeoutMs); })]);
  } catch (error) { throw new ProviderTransportError(providerErrorCode(error));
  } finally { clearTimeout(timer); options.signal?.removeEventListener("abort", abort); }
}
export { providerFetch, publicAddress, ProviderTransportError, providerErrorCode };
