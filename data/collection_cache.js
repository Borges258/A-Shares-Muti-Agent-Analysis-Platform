import { createHash } from "node:crypto";
import { CollectionError, safePublicUrl } from "./bounded_fetch.js";
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
class CollectionCache {
  constructor({ store, clock = () => new Date(), freshMs = 300000 }) { Object.assign(this, { store, clock, freshMs }); }
  read() {
    const saved = this.store.read();
    if (saved?.version !== 1 || !Array.isArray(saved.documents) || !saved.sources || typeof saved.sources !== "object" || Array.isArray(saved.sources)) throw new CollectionError("COLLECTION_CACHE_INVALID");
    return saved;
  }
  key(symbol, scope, sourceId) { return `${symbol}:${scope}:${sourceId}`; }
  update({ symbol, scope, sourceId, records = [], error = null }) {
    const saved = this.read(), now = this.clock().toISOString(), key = this.key(symbol, scope, sourceId);
    const documents = new Map(saved.documents.map((d) => [d.documentId, d]));
    let accepted = 0;
    for (const record of records) {
      const url = safePublicUrl(record.canonicalUrl);
      if (!url || typeof record.content !== "string" || !record.content.trim()) continue;
      const content = record.content.slice(0, 16000), title = String(record.title ?? record.metadata?.title ?? content.slice(0, 100)).slice(0, 300);
      const parsed = record.publishedAt ? new Date(record.publishedAt) : null;
      const publishedAt = parsed && Number.isFinite(parsed.valueOf()) && parsed <= this.clock() ? parsed.toISOString() : null;
      const contentHash = digest({ title, content, publishedAt, metadata: record.metadata ?? null });
      const documentId = digest({ symbol, scope, sourceId, url, contentHash });
      const previous = documents.get(documentId);
      const raw = JSON.stringify(record);
      documents.set(documentId, { documentId, contentHash, symbol, scope, sourceId, sourceType: record.sourceType ?? "PUBLIC_DOCUMENT", url, title, content, publishedAt,
        firstCollectedAt: previous?.firstCollectedAt ?? now, collectedAt: now, evidenceId: record.evidenceId ?? previous?.evidenceId ?? null, status: "PENDING",
        original: Buffer.byteLength(raw) <= 65536 ? structuredClone(record) : { canonicalUrl: url, title, content, publishedAt, truncated: true } });
      accepted++;
    }
    const previous = saved.sources[key];
    const source = { symbol, scope, sourceId, lastAttemptAt: now, lastSuccessAt: error ? previous?.lastSuccessAt ?? null : now,
      lastNonemptyAt: accepted ? now : previous?.lastNonemptyAt ?? null, status: error ? "FAILED" : accepted ? "UPDATED" : "EMPTY", errorCode: error, count: accepted };
    // Cap display-cache history only. The authoritative EvidenceRegistry is never pruned.
    const list = [...documents.values()].sort((a, b) => b.collectedAt.localeCompare(a.collectedAt));
    const perSymbol = new Map(), retained = [];
    for (const doc of list) { const count = perSymbol.get(doc.symbol) ?? 0; if (count < 200 && retained.length < 5000) { retained.push(doc); perSymbol.set(doc.symbol, count + 1); } }
    this.store.write({ version: 1, documents: retained, sources: { ...saved.sources, [key]: source } });
    return source;
  }
  view(symbol) {
    const saved = this.read(), now = this.clock().valueOf();
    return { items: saved.documents.filter((d) => !symbol || d.symbol === symbol).map(({ original, ...d }) => ({ ...d, stale: now - new Date(d.collectedAt).valueOf() > this.freshMs })),
      sources: Object.values(saved.sources).filter((s) => !symbol || s.symbol === symbol), generatedAt: this.clock().toISOString() };
  }
}
export { CollectionCache, digest };
