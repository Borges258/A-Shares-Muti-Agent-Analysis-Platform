import { EastmoneyAshareAdapter, EastmoneyNewsSearchAdapter, SinaFinanceNewsAdapter } from "./real_sources.js";
import { ExchangeDisclosureAdapter } from "./exchange_disclosure_adapter.js";
import { CninfoDisclosureAdapter } from "./cninfo_disclosure_adapter.js";
import { createBoundedFetch } from "./bounded_fetch.js";

// All deterministic adapters in one job share a transport budget. No universe fallback.
function createCollectionSources({ config, clock, fetchImpl = globalThis.fetch }) {
  const transport = createBoundedFetch({ config, fetchImpl });
  const options = { clock, fetchImpl: transport.fetch, timeoutMs: config.timeoutMs, maxPages: 1, pageSize: config.maxRecordsPerSource };
  const market = new EastmoneyAshareAdapter(options), exchange = new ExchangeDisclosureAdapter(options), cninfo = new CninfoDisclosureAdapter(options);
  const news = [new EastmoneyNewsSearchAdapter(options), new SinaFinanceNewsAdapter(options)];
  return [
    { scope: "financials", sourceId: "eastmoney-financials", collect: async ({ symbol }) => (await market.fetchFinancialReports(symbol, { pageSize: config.maxRecordsPerSource }))
      .map((record) => ({ ...record, publishedAt: record.noticeDate ? record.publishedAt : null })) },
    { scope: "disclosures", sourceId: "official-exchange", collect: ({ symbol, window }) => exchange.fetchAnnouncements(symbol, { ...window, pageSize: config.maxRecordsPerSource, maxPages: 1 }) },
    { scope: "disclosures", sourceId: "cninfo", collect: ({ symbol, name, window }) => cninfo.fetchAnnouncements(symbol, { ...window, companyName: name, maxPages: 1 }) },
    ...news.map((adapter) => ({ scope: "news", sourceId: adapter.sourceId, collect: ({ symbol, name }) => adapter.fetchNews({ keyword: name || symbol }) }))
  ];
}
export { createCollectionSources };
