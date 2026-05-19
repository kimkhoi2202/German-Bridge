// Glicko-2 rating system, per Mark Glickman's 2013 paper
// "Example of the Glicko-2 system" — http://www.glicko.net/glicko/glicko2.pdf
//
// Input/output ratings are on the standard Glicko display scale (centered at 1500).
// Internally we convert to Glicko-2 scale (mean 0, stdev 1) using factor 173.7178.

export const DEFAULT_RATING = 1000;
export const DEFAULT_RD = 350;
export const DEFAULT_VOLATILITY = 0.06;
export const DEFAULT_TAU = 0.5;

// Glicko-2 scale constants from Glickman's paper. GLICKO_BASE is the reference
// mean used purely for the linear scale transform — it is intentionally NOT the
// same as DEFAULT_RATING. The Glicko-2 update is shift-invariant, so changing
// the new-player starting rating doesn't require changing the scale base.
export const GLICKO2_SCALE = 173.7178;
export const GLICKO_BASE = 1500;

export type Glicko2Player = {
  rating: number;
  ratingDeviation: number;
  volatility: number;
};

export type Glicko2Opponent = {
  rating: number;
  ratingDeviation: number;
  score: number; // 1 (win), 0.5 (tie), 0 (loss); fractional values allowed
};

export function defaultPlayer(): Glicko2Player {
  return {
    rating: DEFAULT_RATING,
    ratingDeviation: DEFAULT_RD,
    volatility: DEFAULT_VOLATILITY,
  };
}

function toMu(rating: number): number {
  return (rating - GLICKO_BASE) / GLICKO2_SCALE;
}

function toPhi(rd: number): number {
  return rd / GLICKO2_SCALE;
}

function fromMu(mu: number): number {
  return mu * GLICKO2_SCALE + GLICKO_BASE;
}

function fromPhi(phi: number): number {
  return phi * GLICKO2_SCALE;
}

function gFn(phi: number): number {
  return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
}

function eFn(mu: number, muJ: number, phiJ: number): number {
  return 1 / (1 + Math.exp(-gFn(phiJ) * (mu - muJ)));
}

// Step 5 in Glickman 2013: solve for new volatility via the Illinois variant
// of regula falsi. Iterates until |B - A| <= ε.
function solveSigmaPrime(
  delta: number,
  phi: number,
  v: number,
  sigma: number,
  tau: number,
): number {
  const epsilon = 1e-6;
  const a = Math.log(sigma * sigma);

  const f = (x: number): number => {
    const ex = Math.exp(x);
    const phi2v = phi * phi + v + ex;
    const numerator = ex * (delta * delta - phi * phi - v - ex);
    const denominator = 2 * phi2v * phi2v;
    return numerator / denominator - (x - a) / (tau * tau);
  };

  let A = a;
  let B: number;
  if (delta * delta > phi * phi + v) {
    B = Math.log(delta * delta - phi * phi - v);
  } else {
    let k = 1;
    while (f(a - k * tau) < 0) {
      k += 1;
    }
    B = a - k * tau;
  }

  let fA = f(A);
  let fB = f(B);

  // Safety bound on iterations — Illinois converges quickly (typically <20 iters)
  for (let iter = 0; iter < 100; iter += 1) {
    if (Math.abs(B - A) <= epsilon) break;
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else {
      fA = fA / 2;
    }
    B = C;
    fB = fC;
  }

  return Math.exp(A / 2);
}

export function glicko2Update(
  player: Glicko2Player,
  opponents: ReadonlyArray<Glicko2Opponent>,
  tau: number = DEFAULT_TAU,
): Glicko2Player {
  const mu = toMu(player.rating);
  const phi = toPhi(player.ratingDeviation);
  const sigma = player.volatility;

  if (opponents.length === 0) {
    // No games in this rating period: only RD increases, by one step of volatility.
    const phiPrime = Math.sqrt(phi * phi + sigma * sigma);
    return {
      rating: player.rating,
      ratingDeviation: fromPhi(phiPrime),
      volatility: sigma,
    };
  }

  let vInv = 0;
  let outcomeSum = 0;
  for (const opp of opponents) {
    const muJ = toMu(opp.rating);
    const phiJ = toPhi(opp.ratingDeviation);
    const g = gFn(phiJ);
    const e = eFn(mu, muJ, phiJ);
    vInv += g * g * e * (1 - e);
    outcomeSum += g * (opp.score - e);
  }

  const v = 1 / vInv;
  const delta = v * outcomeSum;
  const sigmaPrime = solveSigmaPrime(delta, phi, v, sigma, tau);

  const phiStar = Math.sqrt(phi * phi + sigmaPrime * sigmaPrime);
  const phiPrime = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muPrime = mu + phiPrime * phiPrime * outcomeSum;

  return {
    rating: fromMu(muPrime),
    ratingDeviation: fromPhi(phiPrime),
    volatility: sigmaPrime,
  };
}
