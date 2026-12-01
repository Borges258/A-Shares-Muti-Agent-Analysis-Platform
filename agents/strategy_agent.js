import { hashCoreRules } from "../research/strategy_registry.js";
import { createAgentReport } from "./contracts.js";

class StrategyAssessmentAgent {
  constructor({ clock = () => new Date() } = {}) { this.agentId = "STRATEGY_ASSESSMENT_AGENT"; this.clock = clock; }

  analyze({ symbol, strategies = [] }) {
    const items = strategies.map((strategy) => {
      const reasons = [];
      if (!["LIMITED_LIVE", "APPROVED_LIVE"].includes(strategy.state)) reasons.push("strategy_not_approved_for_live");
      if (!strategy.validation || !["backtest", "outOfSample", "stressTest", "paperTrading"].every((field) => strategy.validation[field] === true)) reasons.push("validation_incomplete");
      if (hashCoreRules(strategy.coreRules) !== strategy.coreRulesHash) reasons.push("strategy_rules_hash_mismatch");
      if (!strategy.transitions?.some((event) => event.to === strategy.state && event.approvalId && ["RISK_APPROVER", "STRATEGY_APPROVER"].includes(event.actorRole))) reasons.push("independent_approval_missing");
      // A registered strategy is not automatically applicable to every symbol/regime.
      reasons.push("symbol_and_market_regime_match_not_validated");
      return { strategyId: strategy.strategyId, version: strategy.version, state: strategy.state, coreRulesHash: strategy.coreRulesHash, reasons, applicable: false };
    });
    return createAgentReport({ agentId: this.agentId, symbol, status: items.length ? "PENDING_VERIFICATION" : "NO_DATA", asOf: this.clock(),
      facts: { strategies: items, applicableCount: 0 }, warnings: [items.length ? "strategy_applicability_requires_validation" : "no_registered_strategy"],
      uncertainty: ["registry validation and applicability are distinct; this agent cannot approve or expand a strategy"], clock: this.clock });
  }
}

export { StrategyAssessmentAgent };
