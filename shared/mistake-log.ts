import { FLAG_BY_CODE } from "./catalog";
import type { ConfusionPair } from "./mistakes";

export const MISTAKES_KEPT = 200;
export const LEGACY_CLEANUP_BATCH = 240;

// Os consumidores usam só os países e a ordem cronológica. Preserve a frequência das trocas.
export interface MistakeEntry extends ConfusionPair {
  atMs: number;
}

export function decodeMistakes(log: string): MistakeEntry[] {
  return log ? log.split("|").map((entry) => {
    // Formato antigo do protótipo: código>resposta>tipo>texto.
    if (entry.includes(">")) {
      const [flagCode, answerCode] = entry.split(">");
      return { flagCode, answerCode, atMs: 0 };
    }
    return {
      flagCode: entry.slice(0, 2),
      answerCode: entry.slice(2, 4).replace("--", ""),
      atMs: Number.parseInt(entry.slice(4), 36) || 0
    };
  }) : [];
}

export function recentMistakes(rows: MistakeEntry[]): MistakeEntry[] {
  return [...rows].sort((a, b) => b.atMs - a.atMs).slice(0, MISTAKES_KEPT);
}

export function encodeMistakes(rows: MistakeEntry[]): string {
  return recentMistakes(rows).map(({ flagCode, answerCode, atMs }) =>
    flagCode + (FLAG_BY_CODE.has(answerCode) ? answerCode : "--") + Math.round(atMs).toString(36)
  ).join("|");
}
