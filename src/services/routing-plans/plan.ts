import type { EffectivePricing } from "./pricing.js";

export const ROUTING_POLICIES = ["free", "efficient", "frontier"] as const;
export type RoutingPolicy = (typeof ROUTING_POLICIES)[number];

export const ROUTING_MODALITIES = [
  "chat",
  "embedding",
  "image",
  "speech",
  "video",
] as const;
export type RoutingModality = (typeof ROUTING_MODALITIES)[number];

export type QualityTier = 1 | 2 | 3;
export type SpeedTier = "fast" | "medium" | "slow";

export interface RoutingCandidateInput {
  model: string;
  mode: string | null;
  pricing: EffectivePricing;
  qualityTier: QualityTier | null;
  speedTier: SpeedTier | null;
}

export interface PlanCandidate {
  model: string;
  quality: QualityTier | null;
  speed: SpeedTier;
  blendedPerToken: number;
  score: number | null;
}

export interface PolicySelection {
  target: string | null;
  candidates: PlanCandidate[];
}

export interface RoutingPlan {
  schema: 1;
  policies: Record<RoutingPolicy, Record<RoutingModality, PolicySelection>>;
}

const MODALITY_BY_MODE: Readonly<Record<string, RoutingModality>> = {
  chat: "chat",
  embedding: "embedding",
  image_generation: "image",
  audio_speech: "speech",
  video_generation: "video",
};

const SPEED_SCORE: Readonly<Record<SpeedTier, number>> = {
  fast: 1,
  medium: 0.5,
  slow: 0,
};

const EFFICIENT_MIN_QUALITY: QualityTier = 2;

export function modalityOfMode(mode: string | null): RoutingModality | null {
  if (mode === null) return null;
  return MODALITY_BY_MODE[mode] ?? null;
}

function byName(a: { model: string }, b: { model: string }): number {
  return a.model < b.model ? -1 : a.model > b.model ? 1 : 0;
}

function qualityScore(quality: QualityTier | null): number {
  return quality === null ? 0 : (quality - 1) / 2;
}

function speedOf(tier: SpeedTier | null): SpeedTier {
  return tier ?? "medium";
}

function normalised(value: number, min: number, max: number): number {
  return max === min ? 0 : (value - min) / (max - min);
}

function selectFree(pool: readonly PlanCandidate[]): PlanCandidate[] {
  return pool
    .filter((candidate) => candidate.blendedPerToken === 0)
    .sort(
      (a, b) =>
        Number(b.quality !== null) - Number(a.quality !== null) ||
        qualityScore(b.quality) - qualityScore(a.quality) ||
        SPEED_SCORE[b.speed] - SPEED_SCORE[a.speed] ||
        byName(a, b),
    );
}

function selectEfficient(
  pool: readonly PlanCandidate[],
  minCost: number,
  maxCost: number,
): PlanCandidate[] {
  return pool
    .filter(
      (candidate) =>
        candidate.quality !== null &&
        candidate.quality >= EFFICIENT_MIN_QUALITY,
    )
    .map((candidate) => ({
      ...candidate,
      score:
        0.5 * qualityScore(candidate.quality) +
        0.3 * (1 - normalised(candidate.blendedPerToken, minCost, maxCost)) +
        0.2 * SPEED_SCORE[candidate.speed],
    }))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || byName(a, b));
}

function selectFrontier(pool: readonly PlanCandidate[]): PlanCandidate[] {
  return pool
    .filter((candidate) => candidate.quality !== null)
    .sort(
      (a, b) =>
        qualityScore(b.quality) - qualityScore(a.quality) ||
        SPEED_SCORE[b.speed] - SPEED_SCORE[a.speed] ||
        a.blendedPerToken - b.blendedPerToken ||
        byName(a, b),
    );
}

function selectionOf(candidates: PlanCandidate[]): PolicySelection {
  return { target: candidates[0]?.model ?? null, candidates };
}

function emptyModalities(): Record<RoutingModality, PolicySelection> {
  return {
    chat: { target: null, candidates: [] },
    embedding: { target: null, candidates: [] },
    image: { target: null, candidates: [] },
    speech: { target: null, candidates: [] },
    video: { target: null, candidates: [] },
  };
}

export function buildRoutingPlan(
  inputs: readonly RoutingCandidateInput[],
): RoutingPlan {
  const seen = new Set<string>();
  const byModality = new Map<RoutingModality, PlanCandidate[]>();
  for (const input of inputs) {
    if (seen.has(input.model)) {
      throw new Error(`duplicate model in routing inputs: ${input.model}`);
    }
    seen.add(input.model);
    const modality = modalityOfMode(input.mode);
    if (modality === null) continue;
    const candidate: PlanCandidate = {
      model: input.model,
      quality: input.qualityTier,
      speed: speedOf(input.speedTier),
      blendedPerToken: input.pricing.free
        ? 0
        : input.pricing.inputPerToken + input.pricing.outputPerToken,
      score: null,
    };
    const list = byModality.get(modality) ?? [];
    list.push(candidate);
    byModality.set(modality, list);
  }

  const policies = {
    free: emptyModalities(),
    efficient: emptyModalities(),
    frontier: emptyModalities(),
  };
  for (const [modality, pool] of byModality) {
    const costs = pool.map((candidate) => candidate.blendedPerToken);
    const minCost = Math.min(...costs);
    const maxCost = Math.max(...costs);
    policies.free[modality] = selectionOf(selectFree(pool));
    policies.efficient[modality] = selectionOf(
      selectEfficient(pool, minCost, maxCost),
    );
    policies.frontier[modality] = selectionOf(selectFrontier(pool));
  }
  return { schema: 1, policies };
}
