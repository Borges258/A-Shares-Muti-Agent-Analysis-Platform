import { MultiAgentCoordinator, decisionHash } from "./coordinator.js";
import { hashSnapshot } from "../storage/snapshot_integrity.js";

function replayAnalysis(saved) {
  if (!saved?.inputSnapshot || !["1.2.0", "1.3.0"].includes(saved.coordinatorVersion) || !saved.inputHash || !saved.decisionHash) return { status: "UNSUPPORTED", reason: "version_or_input_snapshot_missing", tradeAuthorization: false };
  if (hashSnapshot(saved.inputSnapshot) !== saved.inputHash || decisionHash(saved) !== saved.decisionHash) return { status: "MISMATCH", reason: "saved_snapshot_or_decision_hash_mismatch", tradeAuthorization: false };
  const replayed = new MultiAgentCoordinator({ clock: () => new Date(saved.generatedAt) }).analyzeSymbol(saved.inputSnapshot, { collaborative: saved.coordinatorVersion === "1.3.0" });
  return { status: replayed.decisionHash === saved.decisionHash ? "MATCHED" : "MISMATCH", analysisId: saved.analysisId,
    inputHash: saved.inputHash, savedDecisionHash: saved.decisionHash, replayedDecisionHash: replayed.decisionHash,
    tradeAuthorization: false, llmReplayed: false };
}

export { replayAnalysis };
