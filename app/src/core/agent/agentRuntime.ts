/**
 * Dynamically imported heavy AI Agent Runtime bundle (`@langchain/langgraph`,
 * 66-doc BM25 Dysnomia KB, Personal Ops tools, Autopilot tools, Companion tools,
 * and L1 Plan Runner).
 *
 * Loaded lazily on the first agent turn or plan approval so initial Dys2D world
 * boot downloads ZERO `vendor-langgraph` or KB payload.
 */

export { runAgentTurn, trimWireHistory } from "./graph";
export { buildPersonalOpsSystemPrompt, buildPlayerStateMessage } from "./knowledge";
export { executeAgentPlan } from "./planRunner";
export { PERSONAL_OPS_CHAIN_TOOLS, findHomeQingForLau } from "./tools/chainTools";
export {
  buildCompanionStateMessage,
  buildCompanionSystemPrompt,
  buildCompanionTools,
} from "./tools/companionTools";
export { buildAutopilotWorldTools } from "./tools/worldTools";
