import { UnrecoverableError } from "bullmq";
import type { PhaseContext } from "../context";
import { updatePhase } from "../phase-tracker";

export async function runMarketSizing(context: PhaseContext): Promise<void> {
    const { jobId, isDone } = context

    if (isDone("MARKET_SIZING")) {
        return
    }

    await context.progress("MARKET_SIZING", "Sizing the market...")
    await updatePhase(jobId, "MARKET_SIZING", "RUNNING")

    // TODO: Spawn market sizing scrapers
    // TODO: Call AI
    // TODO: Update IdeaCandidate

    const errorMessage = "Original market-sizing pipeline not available; source collection and candidate persistence restoration are pending. No market data was collected."
    await updatePhase(jobId, "MARKET_SIZING", "FAILED", { errorMessage })
    throw new UnrecoverableError(errorMessage)
}