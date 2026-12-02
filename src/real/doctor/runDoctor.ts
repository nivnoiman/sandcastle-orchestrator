import { claudeProvider, resolveAgent, type ResolvedAgent } from "../agents/index.js";
import type { OrchestratorConfig } from "../env.js";

export const DOCTOR_MODEL = "opus";

/** The Doctor is claude opus unless config.json names an `agents.doctor` of its own. */
export function doctorAgent(config: Pick<OrchestratorConfig, "agents" | "model" | "reviewModel">): ResolvedAgent {
  if (config.agents.roles.doctor) return resolveAgent(config, "doctor");
  return { provider: claudeProvider, model: DOCTOR_MODEL };
}
