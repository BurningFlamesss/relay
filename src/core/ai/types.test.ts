import { afterEach, expect, it } from "vitest"
import { getFallbackModels } from "./types.ts"

afterEach(() => {
    delete process.env.OPENROUTER_FALLBACK_MODELS
})

it("uses the configured global fallback chain", () => {
    process.env.OPENROUTER_FALLBACK_MODELS = " provider/one , provider/two ,, "
    expect(getFallbackModels(["provider/primary"])).toEqual(["provider/one", "provider/two"])
})

it("falls back to the per-role defaults when unset", () => {
    delete process.env.OPENROUTER_FALLBACK_MODELS
    const chain = getFallbackModels()
    expect(chain.length).toBeGreaterThan(0)
    expect(chain).toContain("nvidia/nemotron-3.5-lightning:free")
})
