/** Deterministic FSRS-6 memory transitions and learning steps from srs-core/src/fsrs.rs. */
import { RATINGS } from '../types/srs';
import type { Card, IntervalPreview, Rating, SrsParams, Timestamp } from '../types/srs';
import { isRecord } from './assets';

export const MINUTE = 60_000;
export const DAY = 86_400_000;
const MAX_TIME = 8.64e15;

export const DEFAULT_PARAMS: SrsParams = {
  desiredRetention: 0.9,
  dailyNewLimit: 8,
  dailyReviewLimit: 80,
  learningStepsMin: [1, 10],
  relearningStepsMin: [10],
  maxIntervalDays: 365,
  rolloverHour: 4,
  weights: [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001,
    1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014,
    1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
  ],
};

const WEIGHT_BOUNDS = [
  [0.001, 100], [0.001, 100], [0.001, 100], [0.001, 100], [1, 10],
  [0.001, 4], [0.001, 4], [0.001, 0.75], [0, 4.5], [0, 0.8],
  [0.001, 3.5], [0.001, 5], [0.001, 0.25], [0.001, 0.9], [0, 4],
  [0, 1], [1, 6], [0, 2], [0, 2], [0, 0.8], [0.1, 0.8],
] as const;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const within = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

export function checkTime(now: unknown): number {
  if (!within(now, -MAX_TIME, MAX_TIME) || !Number.isInteger(now)) {
    throw new RangeError('Timestamp is outside the Unix millisecond range');
  }
  return now;
}

export function validateParams(value: unknown): SrsParams {
  if (!isRecord(value)) throw new TypeError('Parameters must be an object');
  const integers = {
    dailyNewLimit: [0, 0xffff_ffff], dailyReviewLimit: [0, 0xffff_ffff],
    maxIntervalDays: [1, 36_500], rolloverHour: [0, 23],
  } as const;
  if (!within(value.desiredRetention, 0.70, 0.99)) throw new RangeError('Invalid desiredRetention');
  for (const [key, [min, max]] of Object.entries(integers)) {
    const field = value[key];
    if (!within(field, min, max) || !Number.isInteger(field)) throw new RangeError(`Invalid ${key}`);
  }
  for (const key of ['learningStepsMin', 'relearningStepsMin']) {
    const steps = value[key];
    if (!Array.isArray(steps) || Array.from(steps).some((step) => !within(step, 1 / MINUTE, MAX_TIME / MINUTE / 1.5))) {
      throw new RangeError(`Invalid ${key}`);
    }
  }
  const weights = value.weights;
  if (!Array.isArray(weights) || weights.length !== 21) throw new RangeError('weights must contain 21 FSRS-6 values');
  WEIGHT_BOUNDS.forEach(([min, max], index) => {
    if (!within(weights[index], min, max)) throw new RangeError(`Weight ${index} must be in [${min}, ${max}]`);
  });
  return structuredClone(value) as unknown as SrsParams;
}

const decayFactor = (decay: number) => Math.expm1(-Math.log(0.9) / decay);

function memoryAfterReview(card: Card, rating: Rating, elapsedDays: number, weights: SrsParams['weights']) {
  const initialDifficulty = (grade: Rating) => weights[4] - Math.expm1(weights[5] * (grade - 1));
  if (card.lastReviewAt === null) {
    return { stability: weights[rating - 1]!, difficulty: clamp(initialDifficulty(rating), 1, 10) };
  }
  const { stability: s, difficulty: d } = card;
  const damped = d - weights[6] * (rating - 3) * (10 - d) / 9;
  const difficulty = clamp(weights[7] * initialDifficulty(4) + (1 - weights[7]) * damped, 1, 10);
  let stability: number;
  if (elapsedDays === 0) {
    const gain = Math.exp(weights[17] * (rating - 3 + weights[18])) * s ** -weights[19];
    stability = s * (rating === 1 ? gain : Math.max(1, gain));
  } else {
    const retrievability = (1 + decayFactor(weights[20]) * elapsedDays / s) ** -weights[20];
    const forgotten = 1 - retrievability;
    if (rating === 1) {
      const lapse = weights[11] * d ** -weights[12] * Math.expm1(weights[13] * Math.log1p(s))
        * Math.exp(weights[14] * forgotten);
      stability = Math.min(lapse, s * Math.exp(-weights[17] * weights[18]));
    } else {
      const modifier = rating === 2 ? weights[15] : rating === 4 ? weights[16] : 1;
      const gain = Math.exp(weights[8]) * (11 - d) * s ** -weights[9] * Math.expm1(weights[10] * forgotten);
      stability = s * (1 + gain * modifier);
    }
  }
  return { stability: clamp(stability, 0.001, 36_500), difficulty };
}

function learningStep(card: Card, rating: Rating, params: SrsParams) {
  if (rating === 4 || (card.status === 'review' && rating !== 1)) return null;
  const relearn = card.status === 'review' || card.status === 'relearning' || card.stepMode === 'relearning';
  const steps = relearn ? params.relearningStepsMin : params.learningStepsMin;
  const current = card.stepIndex ?? 0;
  const stepIndex = rating === 1 ? 0 : rating === 2 ? current : current + 1;
  let minutes = steps[stepIndex];
  if (minutes === undefined) return null;
  if (rating === 2 && stepIndex === 0) {
    const second = steps[1];
    minutes = second === undefined ? minutes * 1.5 : (minutes + second) / 2;
  }
  return { status: relearn ? 'relearning' as const : 'learning' as const, stepIndex, minutes };
}

export function schedule(card: Card, rating: Rating, now: Timestamp, params: SrsParams): IntervalPreview {
  checkTime(now);
  if (!RATINGS.includes(rating)) throw new RangeError('Rating must be 1, 2, 3 or 4');
  if (card.status === 'graduated') throw new RangeError('Graduated group must be reactivated first');
  const elapsed = now - (card.lastReviewAt ?? now);
  if (elapsed < 0) throw new RangeError('Review precedes the last review');
  const memory = memoryAfterReview(card, rating, Math.floor(elapsed / DAY), params.weights);
  const decay = params.weights[20];
  const interval = memory.stability * Math.expm1(-Math.log(params.desiredRetention) / decay) / decayFactor(decay);
  const days = clamp(Math.round(interval), 1, params.maxIntervalDays);
  const step = learningStep(card, rating, params);
  const duration = step === null ? days * DAY : Math.round(step.minutes * MINUTE);
  const intervalMinutes = step === null ? null : duration / MINUTE;
  return {
    ...memory, rating, dueAt: checkTime(now + duration), intervalMinutes, scheduledDays: duration / DAY,
    text: intervalMinutes === null ? `${days} 天` : `${Number(intervalMinutes.toFixed(5))} 分钟`,
    status: step?.status ?? 'review', stepIndex: step?.stepIndex ?? null,
  };
}

export function studyDay(now: Timestamp, rolloverHour: number): number {
  const local = new Date(checkTime(now));
  const civil = new Date(0);
  civil.setUTCFullYear(local.getFullYear(), local.getMonth(), local.getDate());
  const day = civil.getTime() / DAY - Number(local.getHours() < rolloverHour);
  if (!Number.isFinite(day)) throw new RangeError('Timestamp outside learning calendar');
  return day;
}
