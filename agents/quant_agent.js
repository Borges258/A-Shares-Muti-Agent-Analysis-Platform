import { analyzeBars } from "../decision/quant_analysis.js";
import { createAgentReport } from "./contracts.js";

class QuantAnalysisAgent {
  constructor({ clock = () => new Date(), lookback = 20 } = {}) { this.agentId = "QUANT_ANALYSIS_AGENT"; this.clock = clock; this.lookback = lookback; }

  analyze({ symbol, barsBySymbol = {} }) {
    const bars = barsBySymbol[symbol];
    const analysis = Array.isArray(bars) && bars.length > 0 ? analyzeBars(bars, { asOf: this.clock().toISOString(), lookback: this.lookback }) : { status: "INSUFFICIENT_DATA", availableBars: 0, requiredBars: this.lookback };
    return createAgentReport({ agentId: this.agentId, symbol, status: analysis.status, asOf: analysis.asOf ?? this.clock(),
      facts: { ...analysis, expectedReturn: null, calibrated: false, admissionReady: false },
      warnings: ["historical_metrics_do_not_satisfy_return_risk_cost_and_exit_calibration"],
      uncertainty: ["descriptive metrics only; costs, exit feasibility and forecast calibration require separate validation"], clock: this.clock });
  }
}

export { QuantAnalysisAgent };
