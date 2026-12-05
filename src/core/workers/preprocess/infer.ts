import { applyRules } from "./rules"
import type { RuleResult } from "./rules"

type SignalForInference = Parameters<typeof applyRules>[0]
export type InferResult = Pick<RuleResult, "authorType" | "intensityScore" | "isDemandSignal">

// Compatibility entry point: deterministic rules only, not AI classification.
// The original model implementation is unavailable.
export async function inferBatch(signals: Array<SignalForInference>): Promise<Array<InferResult>> {
    return signals.map((signal) => {
        const { authorType, intensityScore, isDemandSignal } = applyRules(signal)
        return { authorType, intensityScore, isDemandSignal }
    })
}
