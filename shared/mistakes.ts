import { FLAG_BY_CODE } from "./catalog";

export interface ConfusionPair {
  flagCode: string;
  answerCode: string;
}

export function summarizeConfusions(rows: readonly ConfusionPair[]) {
  const pairs = new Map<string, Map<string, number>>();
  const guesses = new Map<string, number>();
  const bump = (target: string, answer: string) => {
    const counts = pairs.get(target) ?? new Map<string, number>();
    counts.set(answer, (counts.get(answer) ?? 0) + 1);
    pairs.set(target, counts);
  };
  const ranked = (counts: Map<string, number>) =>
    [...counts].sort((a, b) => b[1] - a[1]).map(([code]) => code);

  for (const { flagCode, answerCode } of rows) {
    if (answerCode === flagCode || !FLAG_BY_CODE.has(answerCode) || !FLAG_BY_CODE.has(flagCode)) continue;
    guesses.set(answerCode, (guesses.get(answerCode) ?? 0) + 1);
    bump(flagCode, answerCode);
    bump(answerCode, flagCode);
  }
  return {
    confusions: Object.fromEntries([...pairs].map(([code, counts]) => [code, ranked(counts)])),
    suggested: ranked(guesses)
  };
}
