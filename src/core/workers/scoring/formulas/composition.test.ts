import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CandidateData } from '#/core/types.ts'
import { computeComposite } from './composition'
import { clampUnit, fundingScore, norm, recencyScore } from './normalizers'
import { scoreProblem } from './problem'

const candidate: CandidateData = {
  id: 'fixture',
  cluster: { frequency: 10000, intensityScore: 100, demandSignalCount: 10000, signals: [{ publishedAt: new Date('2200-01-01'), intensityScore: 100 }] },
  competitorMap: [], featureGaps: [], deadCompetitors: [], communitySize: [],
  jobPostingVolume: null, fundingSignals: null, trendDirection: null, whyNow: null
}

afterEach(() => vi.useRealTimers())

describe('bounded scoring heuristics', () => {
  it('treats future dates as age zero rather than unbounded evidence strength', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-05'))
    expect(recencyScore(candidate.cluster!.signals)).toBe(1)
    expect(fundingScore([{ date: '2200-01-01', amount: 1000000 }])).toBe(0.1)
    expect(scoreProblem(candidate)).toBeCloseTo(1)
    const result = computeComposite(candidate)
    for (const score of [result.problemScore, result.competitionScore, result.marketScore, result.timingScore, result.compositeScore, ...Object.values(result.axes)]) {
      expect(score).toBeGreaterThanOrEqual(0)
      expect(score).toBeLessThanOrEqual(1)
    }
  })

  it('preserves historical decay and existing missing-input heuristics', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-05'))
    const oldDate = new Date(Date.now() - 180 * 86400000)
    expect(recencyScore([{ publishedAt: oldDate }])).toBeCloseTo(Math.exp(-1))
    expect(recencyScore([])).toBe(0)
    expect(recencyScore([{ publishedAt: null }])).toBe(0.3)
    expect(fundingScore(null)).toBe(0.3)
    expect(fundingScore([])).toBe(0.3)
    expect(fundingScore([{ date: '2200-01-01' }])).toBe(0.5)
    expect(scoreProblem({ ...candidate, cluster: null })).toBe(0)
  })

  it('clamps out-of-range values and rejects invalid numeric inputs instead of inventing defaults', () => {
    expect(norm(150, 100)).toBe(1)
    expect(norm(-50, 100)).toBe(0)
    expect(norm(50, 0)).toBe(0)
    expect(clampUnit(Infinity)).toBe(1)
    expect(fundingScore([{ date: '2200-01-01', amount: -1 }])).toBe(0)
    expect(() => clampUnit(NaN)).toThrow(RangeError)
    expect(() => recencyScore([{ publishedAt: new Date('invalid') }])).toThrow(RangeError)
  })
})
