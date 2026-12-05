import type { AnalyzeSchema } from "#/schema/analyze";
import { getLatestJobFn, startAnalyzeFn } from "#/server/functions/analyze";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";

export const STAGES = [
    "idle",
    "processing",
    "confirmed",
    "thinking",
    "researching",
    "evaluating",
    "stitching",
    "done",
    "error"
] as const

export type Stage = typeof STAGES[number]

type Input = z.infer<typeof AnalyzeSchema>

interface AnalysisState {
    stage: Stage;
    result: any | null;
    error: string | null;
    jobId: string | null;
}

const INITIAL_STATE: AnalysisState = {
    stage: "idle",
    result: null,
    error: null,
    jobId: null
}

export function useAnalysis() {
    const [state, setState] = useState<AnalysisState>(INITIAL_STATE)
    const esRef = useRef<EventSource | null>(null)
    const retryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const retryCountRef = useRef(0)
    const generationRef = useRef(0)

    const closeConnection = () => {
        generationRef.current++
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
        retryTimerRef.current = undefined
        esRef.current?.close()
        esRef.current = null
    }

    useEffect(() => {
        void rehydrate()
        return closeConnection
    }, [])

    const rehydrate = async () => {
        const generation = generationRef.current
        try {
            const latest = await getLatestJobFn()
            if (generation !== generationRef.current) return

            if (!latest) {
                fallbackToLocalStorage()
                return
            }

            if (latest.status === "failed") {
                setState(prev => ({
                    ...prev,
                    jobId: latest.id,
                    stage: "error",
                    error: latest.error ?? "Previous Analysis Failed"
                }))
                localStorage.removeItem("analysisJobId")
                localStorage.removeItem("analysisStage")
                return
            }

            setState(prev => ({
                ...prev,
                jobId: latest.id,
                stage: latest.lastStage,
            }))
            connectSSE(latest.id)

        } catch {
            if (generation === generationRef.current) fallbackToLocalStorage()
        }
    }

    const connectSSE = (jobId: string) => {
        if (esRef.current) return
        const generation = generationRef.current
        const es = new EventSource(`/api/stream/${jobId}`)
        esRef.current = es

        es.onmessage = (event) => {
            if (generation !== generationRef.current || esRef.current !== es) return
            try {
                const data = JSON.parse(event.data)
                const stage: Stage = data.status === 'COMPLETED' ? 'done'
                    : ['FAILED', 'CANCELLED', 'REFUNDED'].includes(data.status) ? 'error'
                    : STAGES.includes(data.stage) ? data.stage : 'processing'
                setState(prev => ({ ...prev, stage, result: data.result ?? prev.result, error: data.error ?? prev.error }))
                localStorage.setItem('analysisStage', stage)
                if (stage === 'error' || stage === 'done') {
                    closeConnection()
                    localStorage.removeItem('analysisJobId')
                    localStorage.removeItem('analysisStage')
                }
            } catch {
                closeConnection()
                setState(prev => ({ ...prev, stage: 'error', error: 'Failed to parse server response' }))
            }
        }
        es.onerror = () => {
            if (generation !== generationRef.current || esRef.current !== es) return
            es.close()
            esRef.current = null
            if (retryCountRef.current < 3) {
                retryCountRef.current++
                retryTimerRef.current = setTimeout(() => {
                    retryTimerRef.current = undefined
                    if (generation === generationRef.current) connectSSE(jobId)
                }, 1000 * retryCountRef.current)
            } else {
                closeConnection()
                setState(prev => ({ ...prev, stage: 'error', error: 'Live updates disconnected. Reload to recover saved status; this is not a job failure.' }))
            }
        }
    }

    const run = async (input: Input) => {
        closeConnection()
        retryCountRef.current = 0
        const generation = generationRef.current
        setState({
            ...INITIAL_STATE,
            stage: "processing"
        })

        try {

            const { jobId } = await startAnalyzeFn({ data: input })
            if (generation !== generationRef.current) return

            localStorage.setItem("analysisJobId", jobId)
            localStorage.setItem("analysisStage", "processing")

            setState(prev => ({
                ...prev,
                jobId
            }))

            connectSSE(jobId)

        } catch (e) {
            if (generation !== generationRef.current) return
            setState({
                ...INITIAL_STATE,
                stage: "error",
                error: e instanceof Error ? e.message : "Failed to start analysis. Please try again"
            })
        }
    }

    const reset = () => {
        closeConnection()
        retryCountRef.current = 0
        localStorage.removeItem("analysisJobId")
        localStorage.removeItem("analysisStage")
        setState(INITIAL_STATE)
    }

    const fallbackToLocalStorage = () => {
        const savedJobId = localStorage.getItem("analysisJobId")
        const savedStage = localStorage.getItem("analysisStage") as Stage | null

        if (savedJobId && savedStage && !["done", "error"].includes(savedStage)) {
            setState(prev => ({
                ...prev,
                jobId: savedJobId,
                stage: savedStage
            }))
            connectSSE(savedJobId)
        } else {
            // localStorage.removeItem("analysisJobId")
            // localStorage.removeItem("analysisStage")
        }
    }

    return {
        stage: state.stage,
        isRunning: !["idle", "done", "error"].includes(state.stage),
        result: state.result,
        error: state.error,
        jobId: state.jobId,
        run,
        reset
    }
}

