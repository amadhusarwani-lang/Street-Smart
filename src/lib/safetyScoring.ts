import type {
  IndicatorConfidence,
  SafetyAssessment,
  SafetyIndicator,
} from '../types/navigation.ts';

export const SAFETY_WEIGHTS = {
  lighting: 0.35,
  hazards: 0.30,
  pedestrian: 0.20,
  visibility: 0.15,
  green_spaces: 0.0,
} as const;

export const SAFETY_DISCLAIMER =
  'Based solely on available geographical, meteorological, and community records. Missing data is never treated as safe, and no route can be guaranteed safe.';

const CONFIDENCE_RANK: Record<IndicatorConfidence, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
};

/**
 * Transparent route scoring function used across both live worldwide routes and offline packs.
 *
 * Rules:
 * 1. Missing indicators (`missing === true` or `numericValue === null`) receive NO safety credit
 *    and are excluded from the observed average denominator.
 * 2. Ranking score applies a completeness & confidence factor `(0.50 + 0.50 * effectiveTrustRatio)`
 *    so an unmapped corridor with sparse or low-confidence data cannot outrank a well-mapped corridor.
 * 3. `green_spaces` carries 0.00 weight in Night Safety scoring (displayed for context only,
 *    because unlit parks do not increase nighttime safety).
 */
export function buildSafetyAssessment(rawIndicators: SafetyIndicator[]): SafetyAssessment {
  const totalIndicatorsCount = rawIndicators.length;
  let availableIndicatorsCount = 0;
  let observedWeightSum = 0;
  let weightedValueSum = 0;
  const missingIndicators: string[] = [];

  for (const ind of rawIndicators) {
    if (!ind.missing && ind.numericValue !== null && Number.isFinite(ind.numericValue)) {
      availableIndicatorsCount++;
      if (ind.weight > 0) {
        observedWeightSum += ind.weight;
        weightedValueSum += ind.numericValue * ind.weight;
      }
    } else {
      missingIndicators.push(ind.label);
    }
  }

  const indicators: SafetyIndicator[] = rawIndicators.map((ind) => {
    const hasScore = !ind.missing && ind.numericValue !== null && ind.weight > 0 && observedWeightSum > 0;
    return {
      ...ind,
      weightedContribution: hasScore
        ? Number(((ind.numericValue! * ind.weight) / observedWeightSum).toFixed(1))
        : null,
    };
  });

  const dataCompletenessPct =
    totalIndicatorsCount > 0
      ? Math.round((availableIndicatorsCount / totalIndicatorsCount) * 100)
      : 0;

  if (observedWeightSum <= 0) {
    return {
      compositeScore: null,
      rankingScore: null,
      overallConfidence: 'none',
      availableIndicatorsCount,
      totalIndicatorsCount,
      dataCompletenessPct,
      missingIndicators,
      methodologyNote:
        'Weights: Streetlights 35%, Verified Hazards 30%, Pedestrian Infra 20%, Visibility 15%, Green Spaces 0% (context). Insufficient weighted observations to score.',
      disclaimer: SAFETY_DISCLAIMER,
      indicators,
    };
  }

  const compositeScore = Math.round(weightedValueSum / observedWeightSum);
  const totalPositiveWeight =
    SAFETY_WEIGHTS.lighting +
    SAFETY_WEIGHTS.hazards +
    SAFETY_WEIGHTS.pedestrian +
    SAFETY_WEIGHTS.visibility;
  const observedWeightRatio = Math.min(1, observedWeightSum / totalPositiveWeight);

  const CONFIDENCE_MULTIPLIER: Record<IndicatorConfidence, number> = {
    none: 0,
    low: 0.65,
    medium: 0.9,
    high: 1.0,
  };

  let confWeightedSum = 0;
  for (const ind of indicators) {
    if (!ind.missing && ind.numericValue !== null && ind.weight > 0) {
      confWeightedSum += ind.weight * CONFIDENCE_MULTIPLIER[ind.confidence];
    }
  }
  const effectiveTrustRatio = Math.min(1, confWeightedSum / totalPositiveWeight);
  const roundedTrustRatio = Number(effectiveTrustRatio.toFixed(2));

  // Completeness + confidence penalty ensures missing or low-confidence data is never rewarded as safety
  const rankingScore = Math.round(compositeScore * (0.5 + 0.5 * roundedTrustRatio));

  const weightedConfidences = indicators
    .filter((i) => i.weight > 0 && !i.missing)
    .map((i) => CONFIDENCE_RANK[i.confidence]);
  const avgConfRank =
    weightedConfidences.length > 0
      ? weightedConfidences.reduce((a, b) => a + b, 0) / weightedConfidences.length
      : 0;

  let overallConfidence: IndicatorConfidence = 'none';
  if (observedWeightRatio >= 0.7 && avgConfRank >= 2.2) {
    overallConfidence = 'high';
  } else if (observedWeightRatio >= 0.45 && avgConfRank >= 1.5) {
    overallConfidence = 'medium';
  } else if (observedWeightRatio > 0) {
    overallConfidence = 'low';
  }

  return {
    compositeScore,
    rankingScore,
    overallConfidence,
    availableIndicatorsCount,
    totalIndicatorsCount,
    dataCompletenessPct,
    missingIndicators,
    methodologyNote: `Observed score ${compositeScore}/100 across ${Math.round(observedWeightRatio * 100)}% of weighted criteria (Lights 35%, Hazards 30%, Pedestrian 20%, Visibility 15%; Green Spaces 0% context). Confidence-adjusted rank = ${compositeScore} × (0.50 + 0.50 × ${roundedTrustRatio.toFixed(2)}) = ${rankingScore}/100.`,
    disclaimer: SAFETY_DISCLAIMER,
    indicators,
  };
}
