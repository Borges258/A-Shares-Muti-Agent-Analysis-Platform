import { evidenceUsability } from "../data/evidence.js";
import { createAgentReport } from "./contracts.js";

class FactVerificationAgent {
  constructor({ clock = () => new Date() } = {}) { this.agentId = "FACT_VERIFICATION_AGENT"; this.clock = clock; }

  analyze({ symbol, evidence }) {
    const relevant = evidence.filter((record) => record.symbol === symbol || record.metadata?.linkedSymbols?.some((link) => link.symbol === symbol));
    const byId = new Map(evidence.map((record) => [record.evidenceId, record]));
    const items = relevant.map((record) => {
      const assessment = evidenceUsability(record, this.clock());
      const reasons = [...assessment.reasons];
      if (record.duplicateOf) reasons.push("duplicate_evidence_not_independent");
      for (const id of record.verification?.independentEvidenceIds ?? []) {
        const independent = byId.get(id);
        if (!independent || id === record.evidenceId || independent.sourceId === record.sourceId || independent.duplicateOf || independent.symbol !== symbol || !evidenceUsability(independent, this.clock()).usable) reasons.push(`independent_evidence_unusable:${id}`);
      }
      return { evidenceId: record.evidenceId, sourceId: record.sourceId ?? null, scope: record.verification?.verificationScope ?? null, usable: reasons.length === 0, reasons };
    });
    const usableCount = items.filter((item) => item.usable).length;
    return createAgentReport({ agentId: this.agentId, symbol, status: items.length === 0 ? "NO_DATA" : usableCount === items.length ? "READY" : "PENDING_VERIFICATION",
      asOf: this.clock(), evidenceIds: relevant.map((record) => record.evidenceId), facts: { evidenceCount: items.length, usableCount, items },
      warnings: items.filter((item) => !item.usable).map((item) => `unusable_evidence:${item.evidenceId}`),
      uncertainty: ["recorded verification is assessed locally; this agent does not verify new facts or upgrade evidence"], clock: this.clock });
  }
}

export { FactVerificationAgent };
