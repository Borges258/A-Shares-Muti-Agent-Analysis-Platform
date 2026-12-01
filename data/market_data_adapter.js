class DataAdapterError extends Error {
  constructor(message) {
    super(message);
    this.name = "DataAdapterError";
  }
}

class MarketDataAdapter {
  constructor({ sourceId, sourceType }) {
    if (typeof sourceId !== "string" || sourceId.length === 0) throw new DataAdapterError("sourceId is required");
    if (typeof sourceType !== "string" || sourceType.length === 0) throw new DataAdapterError("sourceType is required");
    this.sourceId = sourceId;
    this.sourceType = sourceType;
  }

  async fetchUniverse() {
    throw new DataAdapterError("fetchUniverse is not implemented; provide an authorized market data adapter");
  }

  async fetchSnapshot() {
    throw new DataAdapterError("fetchSnapshot is not implemented; provide an authorized market data adapter");
  }
}

/** Test-only fixture adapter. It does not represent a live market data connection. */
class InMemoryMarketDataAdapter extends MarketDataAdapter {
  constructor({ sourceId = "test-fixture", sourceType = "TEST_FIXTURE", universe = [], snapshot = null } = {}) {
    super({ sourceId, sourceType });
    this.universe = structuredClone(universe);
    this.snapshot = snapshot ? structuredClone(snapshot) : null;
  }

  async fetchUniverse() {
    return structuredClone(this.universe);
  }

  async fetchSnapshot() {
    if (!this.snapshot) throw new DataAdapterError("Test fixture has no snapshot");
    return structuredClone(this.snapshot);
  }
}

export { DataAdapterError, InMemoryMarketDataAdapter, MarketDataAdapter };
