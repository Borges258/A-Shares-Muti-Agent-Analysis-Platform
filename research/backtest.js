class BacktestError extends Error {
  constructor(message) {
    super(message);
    this.name = "BacktestError";
  }
}

function validateInput(bars, holdingPeriod, costs) {
  if (!Array.isArray(bars) || bars.length < 3) throw new BacktestError("At least three bars are required");
  if (!Number.isInteger(holdingPeriod) || holdingPeriod < 2) throw new BacktestError("A-share holdingPeriod must be >= 2 sessions to respect T+1");
  for (const field of ["commissionRate", "taxRate", "slippageRate"]) {
    if (!Number.isFinite(costs?.[field]) || costs[field] < 0 || costs[field] >= 1) throw new BacktestError(`${field} must be explicitly supplied as a ratio in [0, 1)`);
  }
  let previous = -Infinity;
  for (const bar of bars) {
    const timestamp = new Date(bar?.timestamp).valueOf();
    if (!Number.isFinite(timestamp) || timestamp <= previous) throw new BacktestError("Bar timestamps must be valid and strictly increasing");
    previous = timestamp;
    for (const field of ["open", "close"]) {
      if (!Number.isFinite(bar[field]) || bar[field] <= 0) throw new BacktestError(`Bar ${field} must be positive`);
    }
  }
}

function runNextBarBacktest({ bars, signalGenerator, holdingPeriod, costs, initialCash = 1 }) {
  validateInput(bars, holdingPeriod, costs);
  if (typeof signalGenerator !== "function") throw new BacktestError("signalGenerator is required");
  if (!Number.isFinite(initialCash) || initialCash <= 0) throw new BacktestError("initialCash must be positive");
  const trades = [];
  let cash = initialCash;
  for (let signalIndex = 0; signalIndex < bars.length - holdingPeriod; signalIndex += 1) {
    const history = Object.freeze(bars.slice(0, signalIndex + 1).map((bar) => Object.freeze({ ...bar })));
    const signal = signalGenerator(history, signalIndex);
    if (!signal || signal.action !== "BUY") continue;
    const entryIndex = signalIndex + 1;
    const exitIndex = entryIndex + holdingPeriod - 1;
    if (exitIndex >= bars.length) continue;
    const entryBar = bars[entryIndex];
    const exitBar = bars[exitIndex];
    const entryPrice = entryBar.open * (1 + costs.slippageRate);
    const exitPrice = exitBar.close * (1 - costs.slippageRate);
    const entryFeeRate = costs.commissionRate;
    const exitFeeRate = costs.commissionRate + costs.taxRate;
    const entryCost = entryPrice * (1 + entryFeeRate);
    const exitProceeds = exitPrice * (1 - exitFeeRate);
    const returnRate = exitProceeds / entryCost - 1;
    trades.push({
      signalAt: bars[signalIndex].timestamp,
      entryAt: entryBar.timestamp,
      exitAt: exitBar.timestamp,
      signalIndex,
      entryIndex,
      exitIndex,
      entryPrice,
      exitPrice,
      returnRate,
      signalReason: typeof signal.reason === "string" ? signal.reason : "unspecified"
    });
    cash *= 1 + returnRate;
    signalIndex = exitIndex - 1;
  }
  const returns = trades.map((trade) => trade.returnRate);
  const wins = returns.filter((value) => value > 0).length;
  return {
    status: "HISTORICAL_RESEARCH_ONLY",
    initialCash,
    finalCash: cash,
    totalReturn: cash / initialCash - 1,
    tradeCount: trades.length,
    winRate: trades.length === 0 ? null : wins / trades.length,
    trades,
    limitations: ["single-symbol, long-only prototype", "no market impact or capacity model", "no price-limit, suspension, or corporate-action adjustment", "not approval for live trading"]
  };
}

export { BacktestError, runNextBarBacktest };
