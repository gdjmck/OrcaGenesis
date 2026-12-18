import type { GenerationCandidateSummary } from '@orca-genesis/domain';

export interface CandidateObjectiveVector {
  genome_id: string;
  genome_hash: string;
  parent_ids: string[];
  topology: string;
  sample_size: number;
  avg_quality: number;
  std_quality: number;
  avg_reliability: number;
  avg_speed_ms: number;
  avg_speed_score: number;
  avg_tool_efficiency: number;
  avg_maintainability: number;
  hard_gate_pass_rate: number;
}

/**
 * Returns true if candidate A Pareto-dominates candidate B:
 * A is >= B on all objectives and strictly > B on at least one objective.
 * Hard-gate pass rate is strictly prioritized: a candidate passing hard gates
 * always dominates one failing hard gates.
 */
export function dominates(a: CandidateObjectiveVector, b: CandidateObjectiveVector): boolean {
  if (a.hard_gate_pass_rate > 0 && b.hard_gate_pass_rate === 0) return true;
  if (a.hard_gate_pass_rate === 0 && b.hard_gate_pass_rate > 0) return false;

  const objsA = [
    a.avg_quality,
    a.avg_reliability,
    a.avg_speed_score,
    a.avg_tool_efficiency,
    a.avg_maintainability,
  ];
  const objsB = [
    b.avg_quality,
    b.avg_reliability,
    b.avg_speed_score,
    b.avg_tool_efficiency,
    b.avg_maintainability,
  ];

  let strictlyBetter = false;
  for (let i = 0; i < objsA.length; i++) {
    if (objsA[i]! < objsB[i]!) return false;
    if (objsA[i]! > objsB[i]!) strictlyBetter = true;
  }
  return strictlyBetter;
}

/**
 * Non-dominated sorting (NSGA-II style Pareto Front ranking).
 * Rank 1 = Pareto Front (non-dominated set).
 * Note: Per Spec 10.1 & ADR-008, Pareto Front preserves multi-objective tradeoffs
 * and never implies a single unique "best" individual.
 */
export function computeParetoRanks(
  candidates: CandidateObjectiveVector[],
): Map<string, number> {
  const remaining = new Map(candidates.map((c) => [c.genome_id, c]));
  const ranks = new Map<string, number>();
  let currentRank = 1;

  while (remaining.size > 0) {
    const front: string[] = [];
    const list = Array.from(remaining.values());

    for (const c of list) {
      let isDominated = false;
      for (const other of list) {
        if (other.genome_id === c.genome_id) continue;
        if (dominates(other, c)) {
          isDominated = true;
          break;
        }
      }
      if (!isDominated) {
        front.push(c.genome_id);
      }
    }

    // Safety fallback if numerical tie
    if (front.length === 0) {
      for (const c of list) front.push(c.genome_id);
    }

    for (const id of front) {
      ranks.set(id, currentRank);
      remaining.delete(id);
    }
    currentRank += 1;
  }

  return ranks;
}

/**
 * Selects parents for next generation using:
 * 1. Hard-gate preference
 * 2. Pareto rank (Rank 1 elites first)
 * 3. Diversity preservation across topologies
 */
export function selectPopulation(
  candidates: CandidateObjectiveVector[],
  opts: { eliteCount?: number; preserveDiversity?: boolean } = {},
): GenerationCandidateSummary[] {
  const eliteCount = opts.eliteCount ?? 2;
  const preserveDiversity = opts.preserveDiversity ?? true;
  const ranks = computeParetoRanks(candidates);

  const sorted = [...candidates].sort((a, b) => {
    const rankDiff = (ranks.get(a.genome_id) ?? 99) - (ranks.get(b.genome_id) ?? 99);
    if (rankDiff !== 0) return rankDiff;
    if (b.hard_gate_pass_rate !== a.hard_gate_pass_rate) {
      return b.hard_gate_pass_rate - a.hard_gate_pass_rate;
    }
    return b.avg_quality - a.avg_quality;
  });

  const selectedIds = new Set<string>();
  const reasons = new Map<string, string>();
  const seenTopologies = new Set<string>();

  // Pass 1: Elites from Pareto Front
  for (const c of sorted) {
    if (selectedIds.size >= eliteCount) break;
    selectedIds.add(c.genome_id);
    seenTopologies.add(c.topology);
    reasons.set(
      c.genome_id,
      `Selected as Pareto Rank ${ranks.get(c.genome_id)} elite (quality=${c.avg_quality.toFixed(3)}, hard_gate=${(c.hard_gate_pass_rate * 100).toFixed(0)}%)`,
    );
  }

  // Pass 2: Diversity preservation (ensure at least one distinct topology survives if available)
  if (preserveDiversity) {
    for (const c of sorted) {
      if (selectedIds.has(c.genome_id)) continue;
      if (!seenTopologies.has(c.topology)) {
        selectedIds.add(c.genome_id);
        seenTopologies.add(c.topology);
        reasons.set(
          c.genome_id,
          `Selected for topology diversity (${c.topology}, Pareto Rank ${ranks.get(c.genome_id)})`,
        );
        break;
      }
    }
  }

  return sorted.map((c) => {
    const rank = ranks.get(c.genome_id) ?? 99;
    const selected = selectedIds.has(c.genome_id);
    const reason =
      reasons.get(c.genome_id) ??
      (c.hard_gate_pass_rate === 0
        ? `Eliminated: failed deterministic hard-gate checks (Pareto Rank ${rank})`
        : `Not selected: dominated or outside elite/diversity quota (Pareto Rank ${rank})`);

    return {
      genome_id: c.genome_id,
      genome_hash: c.genome_hash,
      parent_ids: c.parent_ids,
      avg_quality: Number(c.avg_quality.toFixed(4)),
      avg_reliability: Number(c.avg_reliability.toFixed(4)),
      avg_speed_ms: Math.round(c.avg_speed_ms),
      avg_tool_efficiency: Number(c.avg_tool_efficiency.toFixed(4)),
      avg_maintainability: Number(c.avg_maintainability.toFixed(4)),
      hard_gate_pass_rate: Number(c.hard_gate_pass_rate.toFixed(4)),
      pareto_rank: rank,
      selected,
      selection_reason: reason,
    };
  });
}

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function stddev(values: number[]): number {
  if (values.length <= 1) return 0;
  const m = mean(values);
  const variance = values.reduce((acc, v) => acc + (v - m) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Unbiased pass@k estimator (1 - C(n - c, k) / C(n, k)).
 */
export function computePassAtK(n: number, c: number, k: number): number {
  if (n <= 0 || k <= 0 || c <= 0) return 0;
  const kEff = Math.min(n, k);
  if (n - c < kEff) return 1;
  let prod = 1;
  for (let i = 0; i < kEff; i++) {
    prod *= (n - c - i) / (n - i);
  }
  return Number((1 - prod).toFixed(4));
}

/**
 * Deterministic Bootstrap 95% Confidence Interval over sample mean.
 */
export function computeBootstrapCI95(values: number[], iterations = 400): { low: number; high: number } {
  if (values.length === 0) return { low: 0, high: 0 };
  if (values.length === 1) {
    const v = Number(values[0]!.toFixed(4));
    return { low: v, high: v };
  }

  // Deterministic Mulberry32 PRNG seeded from sample values for exact reproducibility
  let seed = Math.round(values.reduce((acc, v, idx) => acc + (v * 10007 + idx * 97), 1337)) >>> 0;
  const nextRand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const means: number[] = [];
  const n = values.length;
  for (let b = 0; b < iterations; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const pick = Math.floor(nextRand() * n);
      sum += values[pick]!;
    }
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  const lowIdx = Math.max(0, Math.floor(iterations * 0.025));
  const highIdx = Math.min(iterations - 1, Math.floor(iterations * 0.975));
  return {
    low: Number(means[lowIdx]!.toFixed(4)),
    high: Number(means[highIdx]!.toFixed(4)),
  };
}

/**
 * Non-parametric Mann-Whitney U two-sided p-value + Win/Tie/Loss counts.
 */
export function compareSamplesMannWhitney(
  sampleA: number[],
  sampleB: number[],
): { wins: number; ties: number; losses: number; u_stat: number; p_value: number | null } {
  if (sampleA.length === 0 || sampleB.length === 0) {
    return { wins: 0, ties: 0, losses: 0, u_stat: 0, p_value: null };
  }

  let wins = 0;
  let ties = 0;
  let losses = 0;
  for (const a of sampleA) {
    for (const b of sampleB) {
      if (a > b + 1e-6) wins += 1;
      else if (a < b - 1e-6) losses += 1;
      else ties += 1;
    }
  }

  const uA = wins + 0.5 * ties;
  const n1 = sampleA.length;
  const n2 = sampleB.length;
  if (n1 + n2 < 4) {
    return { wins, ties, losses, u_stat: uA, p_value: null };
  }

  const mu = (n1 * n2) / 2;
  const sigma = Math.sqrt((n1 * n2 * (n1 + n2 + 1)) / 12);
  if (sigma === 0) {
    return { wins, ties, losses, u_stat: uA, p_value: 1 };
  }

  const z = Math.abs(uA - mu) / sigma;
  // Normal survival approximation (Abramowitz & Stegun)
  const t = 1 / (1 + 0.2316419 * z);
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const prob =
    d *
    t *
    (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  const pTwoSided = Math.max(0, Math.min(1, 2 * prob));

  return {
    wins,
    ties,
    losses,
    u_stat: Number(uA.toFixed(2)),
    p_value: Number(pTwoSided.toFixed(4)),
  };
}
