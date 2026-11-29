/**
 * FSRS-6 (21 pesos), o agendador atual do Anki, em TypeScript puro.
 * Pesos e contas batem com o FSRS6Algorithm do ts-fsrs 6.0.1
 * (open-spaced-repetition), inclusive o arredondamento a 8 casas e o teto
 * da estabilidade depois de um lapso. Sem otimizador e sem o pacote.
 */

export const FSRS6_WEIGHTS: readonly number[] = Object.freeze([
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
  0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542
]);

export const S_MIN = 0.001;
export const S_MAX = 36500;
export const DESIRED_RETENTION = 0.9;

export type Grade = 1 | 2 | 3 | 4;

export interface MemoryState {
  stability: number;
  difficulty: number;
}

const W = FSRS6_WEIGHTS;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function roundTo(num: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(num * factor) / factor;
}

/** d = w20 > 0; a curva usa o expoente −d, como no código do ts-fsrs. */
function decayFactor(): { decay: number; factor: number } {
  const decay = -W[20];
  const factor = roundTo(Math.exp(Math.log(0.9) / decay) - 1, 8);
  return { decay, factor };
}

/** R(t, S) = (1 + F·t/S)^(−d), com F escolhido para R(S, S) = 0,9. */
export function retrievability(elapsedDays: number, stability: number): number {
  if (!(stability > 0) || !(elapsedDays >= 0)) return 0;
  const { decay, factor } = decayFactor();
  return roundTo(Math.pow(1 + (factor * elapsedDays) / stability, decay), 8);
}

/** I(r, S) em dias inteiros, no mínimo 1. */
export function intervalAtRetention(stability: number, retention = DESIRED_RETENTION): number {
  const { decay, factor } = decayFactor();
  const raw = (stability / factor) * (Math.pow(retention, 1 / decay) - 1);
  return Math.max(1, Math.round(raw));
}

export function stability0(grade: Grade): number {
  return clamp(W[grade - 1], S_MIN, S_MAX);
}

/** D0 sem clamp. A reversão à média usa este valor; o estado inicial clampa. */
function rawDifficulty(grade: Grade): number {
  return roundTo(W[4] - Math.exp((grade - 1) * W[5]) + 1, 8);
}

export function difficulty0(grade: Grade): number {
  return clamp(rawDifficulty(grade), 1, 10);
}

function nextDifficulty(difficulty: number, grade: Grade): number {
  const delta = -W[6] * (grade - 3);
  const next = difficulty + roundTo((delta * (10 - difficulty)) / 9, 8);
  const reverted = roundTo(W[7] * rawDifficulty(4) + (1 - W[7]) * next, 8);
  return clamp(reverted, 1, 10);
}

function recallStability(difficulty: number, stability: number, retr: number, grade: Grade): number {
  const hard = grade === 2 ? W[15] : 1;
  const easy = grade === 4 ? W[16] : 1;
  const grown =
    stability *
    (1 +
      Math.exp(W[8]) *
        (11 - difficulty) *
        Math.pow(stability, -W[9]) *
        (Math.exp((1 - retr) * W[10]) - 1) *
        hard *
        easy);
  return roundTo(clamp(grown, S_MIN, S_MAX), 8);
}

function forgetStability(difficulty: number, stability: number, retr: number): number {
  const formula =
    W[11] *
    Math.pow(difficulty, -W[12]) *
    (Math.pow(stability + 1, W[13]) - 1) *
    Math.exp((1 - retr) * W[14]);
  const capped = roundTo(clamp(formula, S_MIN, S_MAX), 8);
  // Com curto prazo ligado, C = S·exp(−w17·w18) limita a estabilidade pós-lapso.
  const floor = roundTo(stability / Math.exp(W[17] * W[18]), 8);
  return clamp(floor, S_MIN, capped);
}

function shortTermStability(stability: number, grade: Grade): number {
  const sinc = Math.pow(stability, -W[19]) * Math.exp(W[17] * (grade - 3 + W[18]));
  const factor = grade >= 2 ? Math.max(sinc, 1) : sinc;
  return roundTo(clamp(stability * factor, S_MIN, S_MAX), 8);
}

/**
 * Próxima estabilidade e dificuldade. elapsedDays = 0 dispara o curto prazo:
 * Again pode reduzir S; Hard, Good e Easy não descem de S. A atualização de
 * estabilidade usa D e S de antes da revisão.
 */
export function nextMemory(prev: MemoryState | undefined, elapsedDays: number, grade: Grade): MemoryState {
  const difficulty = prev?.difficulty ?? 0;
  const stability = prev?.stability ?? 0;
  if (difficulty === 0 && stability === 0) {
    return { difficulty: difficulty0(grade), stability: stability0(grade) };
  }
  const retr = retrievability(elapsedDays, stability);
  const nextStability =
    elapsedDays === 0
      ? shortTermStability(stability, grade)
      : grade === 1
        ? forgetStability(difficulty, stability, retr)
        : recallStability(difficulty, stability, retr, grade);
  return { difficulty: nextDifficulty(difficulty, grade), stability: nextStability };
}
