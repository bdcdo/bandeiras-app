import {
  FAMILIES,
  FAMILY_BY_ID,
  FLAG_BY_CODE,
  FLAGS,
  NEIGHBORHOODS,
  STAGES,
  type FamilyInfo,
  type FlagCompact
} from "./catalog";
import {
  DESIRED_RETENTION,
  S_MIN,
  S_MAX,
  difficulty0,
  intervalAtRetention,
  nextMemory,
  retrievability,
  type Grade,
  type MemoryState
} from "./fsrs";

export const DAY_MS = 86_400_000;

/**
 * Depois de um erro, a bandeira só volta a vencer em 10 minutos. Na mesma sessão,
 * o reteste dela vem algumas perguntas depois (ver RETEST_GAP no cliente), dando
 * tempo de esquecer um pouco antes de tentar de novo.
 */
export const RELEARN_DELAY_MS = 10 * 60_000;

export interface CardState {
  /** Estabilidade FSRS em dias (S). O fuzz do vencimento não entra aqui. */
  stability: number;
  /** Dificuldade FSRS, de 1 a 10. */
  difficulty: number;
  /** Última revisão (epoch ms) */
  t: number;
  /** Próximo vencimento (epoch ms) */
  n: number;
  /** Acertos que contaram repetição */
  reps: number;
  /** Lapses: Again numa carta que já estava em revisão */
  lapses: number;
  /** Fase pedagógica. "nova" não é gravada. */
  state: Exclude<CardPhase, "nova">;
}

export type CardsMap = Record<string, CardState>;

export type CardPhase = "nova" | "aprendendo" | "revisando" | "dominada";

export type ReviewOutcome = "correct" | "mc_correct" | "wrong" | "known" | "introduced";

export interface UserSettings {
  dailyGoal: number;
  newPerSession: number;
  preferTyping: boolean;
}

export const DEFAULT_SETTINGS: UserSettings = {
  dailyGoal: 12,
  newPerSession: 4,
  preferTyping: true
};

const PHASE_RANK: Record<CardState["state"], number> = { aprendendo: 1, revisando: 2, dominada: 3 };

function asPhase(value: unknown): CardState["state"] | undefined {
  if (value === "aprendendo" || value === "revisando" || value === "dominada") return value;
  if (value === 1) return "aprendendo";
  if (value === 2) return "revisando";
  if (value === 3) return "dominada";
  return undefined;
}

function phaseFromLegacyReps(reps: number): CardState["state"] {
  if (reps < 2) return "aprendendo";
  if (reps < 4) return "revisando";
  return "dominada";
}

/** D0(Good), subindo um passo amortecido em direção a 10 por erro antigo. */
function difficultyFromLegacyErrors(errors: number): number {
  let difficulty = difficulty0(3);
  for (let i = 0; i < errors; i++) difficulty = Math.min(10, difficulty + (10 - difficulty) / 9);
  return difficulty;
}

function parseLegacyCard(val: readonly unknown[]): CardState | undefined {
  const r = Number(val[0]);
  const storedTime = Number(val[2]);
  const t = storedTime < 100_000_000_000 ? storedTime * 1000 : storedTime;
  const n = Number(val[3]) * 1000;
  const e = Math.max(0, Math.floor(Number(val[5])));
  if (![r, t, n].every(Number.isFinite)) return undefined;
  const scheduledDays = (n - t) / DAY_MS;
  return {
    stability: Math.min(S_MAX, Math.max(S_MIN, scheduledDays)),
    difficulty: difficultyFromLegacyErrors(e),
    t,
    n,
    reps: Math.max(0, Math.round(r)),
    lapses: e,
    state: phaseFromLegacyReps(r)
  };
}

function parseCurrentCard(val: readonly unknown[]): CardState | undefined {
  const stability = Number(val[0]);
  const difficulty = Number(val[1]);
  const t = Number(val[2]);
  const n = Number(val[3]);
  const reps = Math.max(0, Math.floor(Number(val[4])));
  const lapses = Math.max(0, Math.floor(Number(val[5])));
  const state = asPhase(val[6]);
  if (!state || ![stability, difficulty, t, n].every(Number.isFinite)) return undefined;
  return { stability, difficulty, t, n, reps, lapses, state };
}

/**
 * Aceita o formato antigo [r, m, t, nSeg, s, e] e o v2
 * [S, D, tMs, nMs, reps, lapses, estado]. t antigo em segundos continua válido.
 */
export function parseCardsJson(raw: string): CardsMap {
  if (!raw || raw === "{}") return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const version = parsed.v;
    const out: CardsMap = {};
    for (const [code, val] of Object.entries(parsed)) {
      if (code === "v" || !FLAG_BY_CODE.has(code) || !Array.isArray(val)) continue;
      const card =
        val.length >= 7 && (version === 2 || typeof val[6] === "string" || typeof val[6] === "number")
          ? parseCurrentCard(val)
          : val.length >= 6
            ? parseLegacyCard(val)
            : undefined;
      if (card) out[code] = card;
    }
    return out;
  } catch {
    return {};
  }
}

export function serializeCardsJson(cards: CardsMap): string {
  const compact: Record<string, number | [number, number, number, number, number, number, CardState["state"]]> = { v: 2 };
  for (const [code, c] of Object.entries(cards)) {
    if (!FLAG_BY_CODE.has(code) || !c || c.t <= 0) continue;
    compact[code] = [
      Math.round(c.stability * 1e8) / 1e8,
      Math.round(c.difficulty * 1e8) / 1e8,
      Math.round(c.t),
      Math.round(c.n),
      Math.max(0, Math.floor(c.reps)),
      Math.max(0, Math.floor(c.lapses)),
      c.state
    ];
  }
  return JSON.stringify(compact);
}

/** Probabilidade de acerto agora, pela curva do FSRS. */
export function memoryAt(card: CardState | undefined, nowMs: number): number {
  if (!card || card.t <= 0 || !(card.stability > 0)) return 0;
  const elapsedDays = Math.max(0, (nowMs - card.t) / DAY_MS);
  return retrievability(elapsedDays, card.stability);
}

export function cardPhase(card: CardState | undefined): CardPhase {
  if (!card || card.t <= 0 || !card.state) return "nova";
  return card.state;
}

export function isDue(card: CardState | undefined, nowMs: number): boolean {
  if (!card || card.t <= 0) return false;
  return card.n <= nowMs;
}

/** Menos de um dia conta como revisão do mesmo dia: o modelo recebe elapsedDays = 0. */
function modelElapsedDays(prevT: number, nowMs: number): number {
  const days = (nowMs - prevT) / DAY_MS;
  if (!Number.isFinite(days) || days < 1) return 0;
  return days;
}

const GRADE: Record<Exclude<ReviewOutcome, "introduced">, Grade> = {
  wrong: 1,
  mc_correct: 2,
  correct: 3,
  known: 4
};

function phaseAfterSuccess(stability: number, reps: number): CardState["state"] {
  if (reps >= 4 || stability >= 21) return "dominada";
  return "revisando";
}

/**
 * Fuzz pequeno no vencimento, no estilo Anki, para as bandeiras não vencerem
 * no mesmo minuto. Não altera a estabilidade.
 */
function fuzzedDueMs(nowMs: number, intervalDays: number): number {
  const rounded = Math.max(1, Math.round(intervalDays));
  let days = rounded;
  if (rounded >= 3) {
    let delta = 1;
    const ranges: ReadonlyArray<readonly [number, number, number]> = [
      [2.5, 7, 0.15],
      [7, 20, 0.1],
      [20, Number.POSITIVE_INFINITY, 0.05]
    ];
    for (const [start, end, factor] of ranges) {
      delta += factor * Math.max(Math.min(rounded, end) - start, 0);
    }
    const min = Math.max(1, Math.round(rounded - delta));
    const max = Math.max(min, Math.round(rounded + delta));
    days = min + Math.floor(Math.random() * (max - min + 1));
  }
  const jitterMs = Math.floor((Math.random() - 0.5) * 30 * 60_000);
  return nowMs + days * DAY_MS + jitterMs;
}

function scheduleSuccess(memory: MemoryState, nowMs: number, reps: number, lapses: number): CardState {
  return {
    stability: memory.stability,
    difficulty: memory.difficulty,
    t: nowMs,
    n: fuzzedDueMs(nowMs, intervalAtRetention(memory.stability, DESIRED_RETENTION)),
    reps,
    lapses,
    state: phaseAfterSuccess(memory.stability, reps)
  };
}

function blankMemory(): MemoryState {
  return { stability: 0, difficulty: 0 };
}

export function applyReview(prev: CardState | undefined, outcome: ReviewOutcome, nowMs: number): CardState {
  if (outcome === "introduced") {
    if (prev && prev.t > 0) return prev;
    const memory = nextMemory(blankMemory(), 0, 1);
    return {
      stability: memory.stability,
      difficulty: memory.difficulty,
      t: nowMs,
      n: nowMs + RELEARN_DELAY_MS,
      reps: 0,
      lapses: 0,
      state: "aprendendo"
    };
  }

  const grade = GRADE[outcome];
  const hasState = Boolean(prev && prev.t > 0 && prev.stability > 0 && prev.difficulty > 0);
  if (!hasState || !prev) {
    const memory = nextMemory(blankMemory(), 0, grade);
    if (outcome === "wrong") {
      return {
        stability: memory.stability,
        difficulty: memory.difficulty,
        t: nowMs,
        n: nowMs + RELEARN_DELAY_MS,
        reps: 0,
        lapses: 0,
        state: "aprendendo"
      };
    }
    const reps = outcome === "known" ? 2 : 1;
    return scheduleSuccess(memory, nowMs, reps, 0);
  }

  const elapsed = modelElapsedDays(prev.t, nowMs);
  const memory = nextMemory({ stability: prev.stability, difficulty: prev.difficulty }, elapsed, grade);
  if (outcome === "wrong") {
    return {
      stability: memory.stability,
      difficulty: memory.difficulty,
      t: nowMs,
      n: nowMs + RELEARN_DELAY_MS,
      reps: prev.reps,
      lapses: prev.lapses + (prev.state === "aprendendo" ? 0 : 1),
      state: "aprendendo"
    };
  }
  const reps = outcome === "known" ? Math.max(prev.reps + 1, 2) : prev.reps + 1;
  return scheduleSuccess(memory, nowMs, reps, prev.lapses);
}

function cardMoreAdvanced(a: CardState, b: CardState): boolean {
  const byPhase = PHASE_RANK[a.state] - PHASE_RANK[b.state];
  if (byPhase !== 0) return byPhase > 0;
  if (a.reps !== b.reps) return a.reps > b.reps;
  if (a.stability !== b.stability) return a.stability > b.stability;
  return a.t > b.t;
}

export function mergeCardsMaps(base: CardsMap, incoming: CardsMap): CardsMap {
  const merged: CardsMap = { ...base };
  for (const [code, inc] of Object.entries(incoming)) {
    const cur = merged[code];
    if (!cur) {
      merged[code] = inc;
      continue;
    }
    const winner = cardMoreAdvanced(inc, cur) ? inc : cur;
    const other = winner === inc ? cur : inc;
    // O estado mais avançado fica. Um vencimento mais cedo, ainda de pé
    // depois da última revisão desse estado, não se perde.
    if (other.n < winner.n && other.n >= winner.t) {
      merged[code] = { ...winner, n: other.n };
    } else {
      merged[code] = winner;
    }
  }
  return merged;
}

/** As duas bandeiras compartilham uma família visual curada. */
export function sharesVisualFamily(a: string, b: string): boolean {
  const left = FLAG_BY_CODE.get(a)?.g;
  const right = FLAG_BY_CODE.get(b)?.g;
  if (!left?.length || !right?.length) return false;
  const ids = new Set(right);
  return left.some((id) => ids.has(id));
}

/**
 * Grava a resposta. Se o erro nomeia outra bandeira que já tem carta e é par
 * indiscernível ou da mesma família, só antecipa o vencimento dela: a pessoa
 * não revisou essa carta, então a estabilidade e os lapses ficam.
 */
export function applyStudyAnswer(
  cards: CardsMap,
  code: string,
  outcome: ReviewOutcome,
  nowMs: number,
  answerCode?: string
): CardsMap {
  const next: CardsMap = { ...cards, [code]: applyReview(cards[code], outcome, nowMs) };
  if (outcome !== "wrong") return next;
  const named = answerCode?.trim().toLowerCase();
  if (!named || named === code || !FLAG_BY_CODE.has(named)) return next;
  if (!areIndiscernible(code, named) && !sharesVisualFamily(code, named)) return next;
  const partner = next[named];
  if (!partner || partner.t <= 0) return next;
  const soon = nowMs + RELEARN_DELAY_MS;
  if (partner.n <= soon) return next;
  return { ...next, [named]: { ...partner, n: soon } };
}

export function countPhases(cards: CardsMap, nowMs: number) {
  let aprendendo = 0;
  let revisando = 0;
  let dominada = 0;
  let dueCount = 0;

  for (const flag of FLAGS) {
    const c = cards[flag.c];
    const phase = cardPhase(c);
    if (phase === "aprendendo") aprendendo++;
    else if (phase === "revisando") revisando++;
    else if (phase === "dominada") dominada++;
    if (isDue(c, nowMs)) dueCount++;
  }

  const learned = aprendendo + revisando + dominada;
  const novas = FLAGS.length - learned;
  return { novas, aprendendo, revisando, dominada, learned, dueCount };
}

export function formatIntervalPt(dueAtMs: number, nowMs: number): string {
  const diffHours = Math.max(0, (dueAtMs - nowMs) / 3_600_000);
  if (diffHours < 1) return "ainda nesta sessão";
  if (diffHours < 20) return `em ${Math.max(1, Math.round(diffHours))}h`;
  const days = Math.round(diffHours / 24);
  if (days <= 1) return "amanhã";
  if (days < 30) return `em ${days} dias`;
  if (days < 365) {
    const months = Math.round(days / 30);
    return months <= 1 ? "em 1 mês" : `em ${months} meses`;
  }
  const years = Math.round(days / 365);
  return years <= 1 ? "em 1 ano" : `em ${years} anos`;
}

// ---------- Normalização de rótulo e aliases (portada de bdcdo/bandeiras) ----------

const ARTIGOS_INICIAIS = new Set(["a", "o", "as", "os", "the"]);

export function normalizarRotulo(texto: string): string {
  const palavras = texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[-\u2010-\u2015'\u2019]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  let inicio = 0;
  for (let i = 0; i < palavras.length - 1; i++) {
    if (ARTIGOS_INICIAIS.has(palavras[i] ?? "")) {
      inicio = i + 1;
    } else {
      break;
    }
  }
  return palavras.slice(inicio).join(" ");
}

/**
 * Nomes antigos ou populares que valem como resposta, com a explicação do nome
 * preferido hoje. Aparecem como nota quando a pessoa usa um deles.
 */
const NAME_NOTES: readonly { code: string; name: string; note: string }[] = [
  { code: "cz", name: "Tchecoslováquia", note: "A Tchecoslováquia se dividiu em 1993 em Tchéquia e Eslováquia. A Tchéquia ficou com a bandeira antiga; o nome hoje é Tchéquia (ou República Tcheca)." },
  { code: "mm", name: "Birmânia", note: "Birmânia é o nome antigo. Desde 1989 o país se chama Mianmar, e a bandeira atual é de 2010." },
  { code: "sz", name: "Suazilândia", note: "Suazilândia é o nome antigo. Desde 2018 o país se chama Essuatíni." },
  { code: "mk", name: "Macedônia", note: "Desde 2019 o nome oficial é Macedônia do Norte." },
  { code: "cd", name: "Zaire", note: "Zaire foi o nome da República Democrática do Congo de 1971 a 1997, com outra bandeira." },
  { code: "lk", name: "Ceilão", note: "Ceilão é o nome antigo. Desde 1972 o país se chama Sri Lanka." },
  { code: "ir", name: "Pérsia", note: "Pérsia é o nome antigo. Desde 1935 o país se chama Irã." },
  { code: "th", name: "Sião", note: "Sião é o nome antigo. Desde 1939 o país se chama Tailândia." },
  { code: "bj", name: "Daomé", note: "Daomé é o nome antigo. Desde 1975 o país se chama Benin." },
  { code: "bf", name: "Alto Volta", note: "Alto Volta é o nome antigo. Desde 1984 o país se chama Burquina Faso." },
  { code: "kh", name: "Kampuchea", note: "Kampuchea foi o nome oficial nos anos 1970 e 80; hoje é Camboja." }
];

const LABEL_NOTES: ReadonlyMap<string, string> = new Map(
  NAME_NOTES.map((n) => [normalizarRotulo(n.name), n.note])
);

const LABEL_INDEX: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const f of FLAGS) {
    map.set(normalizarRotulo(f.n), f.c);
    for (const alias of f.a ?? []) {
      const norm = normalizarRotulo(alias);
      if (!map.has(norm)) map.set(norm, f.c);
    }
  }
  for (const n of NAME_NOTES) {
    const norm = normalizarRotulo(n.name);
    if (!map.has(norm)) map.set(norm, n.code);
  }
  return map;
})();

/** Distância de edição com transposição (Damerau restrita): troca, falta, sobra ou inversão de letras. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** Quantos erros de digitação toleramos para um nome desse tamanho. */
function typoTolerance(len: number): number {
  if (len < 4) return 0;
  if (len < 6) return 1;
  return 2;
}

/**
 * Converte o que a pessoa digitou no código do país. Aceita acentos faltando,
 * aliases e pequenos erros de digitação ("belgica m", "alemnaha"), desde que o
 * palpite fique claramente mais perto de um único país.
 */
export function resolveCountryInput(input: string): string | undefined {
  return resolveCountryInputDetailed(input)?.code;
}

/** Como resolveCountryInput, mas também devolve a explicação quando a pessoa usou um nome antigo ou popular. */
export function resolveCountryInputDetailed(
  input: string
): { code: string; note?: string } | undefined {
  const norm = normalizarRotulo(input);
  if (!norm) return undefined;
  const exact = LABEL_INDEX.get(norm);
  if (exact) return { code: exact, note: LABEL_NOTES.get(norm) };

  let best: { code: string; label: string; dist: number } | undefined;
  let secondDist = Infinity;
  for (const [label, code] of LABEL_INDEX) {
    const max = typoTolerance(label.length);
    if (max === 0) continue;
    const d = editDistance(norm, label, max);
    if (d > max) continue;
    if (!best || d < best.dist) {
      if (best && best.code !== code) secondDist = best.dist;
      best = { code, label, dist: d };
    } else if (code !== best.code && d < secondDist) {
      secondDist = d;
    }
  }
  if (!best || secondDist <= best.dist) return undefined;
  return { code: best.code, note: LABEL_NOTES.get(best.label) };
}

/**
 * Os nomes dos dois países são fáceis de trocar (Áustria/Austrália, Níger/Nigéria,
 * Guiné/Guiné-Bissau)? Serve para avisar que o erro foi de nome, não de bandeira.
 */
export function namesLookAlike(a: string, b: string): boolean {
  const na = normalizarRotulo(FLAG_BY_CODE.get(a)?.n ?? "");
  const nb = normalizarRotulo(FLAG_BY_CODE.get(b)?.n ?? "");
  if (!na || !nb || na === nb) return false;
  // Um nome dentro do outro: Níger/Nigéria, Congo/RD Congo, Dominica/República Dominicana
  if (Math.min(na.length, nb.length) >= 3 && (na.includes(nb) || nb.includes(na))) return true;
  // Mesma palavra principal no fim: República do Congo / República Democrática do Congo
  const lastA = na.split(" ").pop() ?? "";
  if (lastA.length >= 4 && na.includes(" ") && nb.includes(" ") && lastA === nb.split(" ").pop()) return true;
  const shortest = Math.min(na.length, nb.length);
  const max = shortest >= 9 ? 3 : shortest >= 6 ? 2 : 1;
  return editDistance(na, nb, max) <= max;
}

// ---------- Pares indiscerníveis & traços distintivos ----------

export function getIndiscerniblePartners(code: string): string[] {
  const out = new Set<string>();
  for (const fam of FAMILIES) {
    for (const [a, b] of fam.pares ?? []) {
      if (a === code) out.add(b);
      if (b === code) out.add(a);
    }
  }
  return [...out];
}

export function areIndiscernible(a: string, b: string): boolean {
  return getIndiscerniblePartners(a).includes(b);
}

export interface DistinctiveInfo {
  familyName: string;
  targetTrait: string;
  otherTrait?: string;
}

export function getDistinctiveInfo(targetCode: string, otherCode?: string): DistinctiveInfo | undefined {
  const target = FLAG_BY_CODE.get(targetCode);
  if (!target) return undefined;

  if (otherCode) {
    // 1. Família visual em comum
    for (const gid of target.g ?? []) {
      const fam = FAMILY_BY_ID.get(gid);
      if (fam && fam.membros.includes(otherCode) && fam.traco[targetCode]) {
        return {
          familyName: fam.nome,
          targetTrait: fam.traco[targetCode],
          otherTrait: fam.traco[otherCode]
        };
      }
    }
    // 2. Vizinhança visual em comum
    for (const viz of NEIGHBORHOODS) {
      if (viz.membros.includes(targetCode) && viz.membros.includes(otherCode) && viz.traco[targetCode]) {
        return {
          familyName: viz.nome,
          targetTrait: viz.traco[targetCode],
          otherTrait: viz.traco[otherCode]
        };
      }
    }
  }

  // 3. Primeira família do alvo
  const firstGid = target.g?.[0];
  if (firstGid) {
    const fam = FAMILY_BY_ID.get(firstGid);
    if (fam && fam.traco[targetCode]) {
      return { familyName: fam.nome, targetTrait: fam.traco[targetCode] };
    }
  }

  return undefined;
}

export function getLearnedFamilySiblings(code: string, cards: CardsMap): { flag: FlagCompact; family: FamilyInfo }[] {
  const target = FLAG_BY_CODE.get(code);
  if (!target?.g?.length) return [];
  const seen = new Set<string>();
  const out: { flag: FlagCompact; family: FamilyInfo }[] = [];
  for (const gid of target.g) {
    const fam = FAMILY_BY_ID.get(gid);
    if (!fam) continue;
    for (const m of fam.membros) {
      if (m === code || seen.has(m)) continue;
      if (cardPhase(cards[m]) !== "nova") {
        const flag = FLAG_BY_CODE.get(m);
        if (flag) {
          seen.add(m);
          out.push({ flag, family: fam });
        }
      }
    }
  }
  return out.slice(0, 3);
}

// ---------- Confusões clássicas ----------

/**
 * Grupos de bandeiras que se confundem pelo desenho. Dentro de cada grupo, todas tendem a
 * aparecer juntas nas opções, para a múltipla escolha cobrar justamente a diferença.
 */
const FLAG_LOOKALIKES: readonly (readonly string[])[] = [
  ["si", "sk", "ru", "rs"], // tricolores eslavos com brasão
  ["hr", "py", "rs"],
  ["id", "mc", "pl"],
  ["ro", "td", "ad", "md"],
  ["ie", "ci", "it"],
  ["in", "ne"],
  ["au", "nz", "tv"],
  ["nl", "lu"],
  ["co", "ec", "ve"],
  ["ml", "gn", "sn", "cm"],
  ["at", "lv", "lb"],
  ["no", "is", "dk"],
  ["se", "fi"],
  ["us", "lr", "my"],
  ["iq", "eg", "ye"],
  ["qa", "bh"],
  ["ht", "li"],
  ["hn", "ni", "sv", "gt"],
  ["gh", "bo", "lt", "et"],
  ["jo", "sd", "kw", "ae", "ss"],
  ["be", "de"],
  ["cr", "th"],
  ["mx", "it"],
  ["hu", "bg", "ir", "tj"],
  ["tz", "cg", "na"],
  ["ke", "ss", "mw"],
  ["tt", "kn"],
  ["tr", "tn"],
  ["pk", "mr", "tm"],
  ["bd", "jp", "pw"],
  ["cz", "ph", "cu"],
  ["ga", "sl"],
  ["bj", "gw", "mg"],
  ["al", "me"],
  ["ua", "pw"],
  ["so", "fm"],
  ["dz", "ly", "az"],
  ["kh", "la", "kp", "cr", "th"],
  ["kr", "jp", "bd", "pw"],
  ["cd", "tz", "na", "sb"],
  ["cg", "tz", "kn", "tt"],
  ["ba", "bb", "ua", "pw"],
  ["cn", "vn", "ma", "tr"],
  ["no", "is", "dk", "fi", "se"],
  ["gb", "au", "nz", "fj"],
  ["pt", "by", "mg"],
  ["sl", "gm", "ga", "uz"],
  ["ae", "kw", "jo", "sd"]
];

/** Grupos de países cujos NOMES se confundem (útil quando as opções são nomes). */
const NAME_LOOKALIKES: readonly (readonly string[])[] = [
  ["si", "sk"],
  ["ne", "ng"],
  ["at", "au"],
  ["gn", "gw", "gq", "pg"],
  ["dm", "do"],
  ["cg", "cd"],
  ["ir", "iq"],
  ["mr", "mu"],
  ["gm", "zm"],
  ["se", "ch"],
  ["lv", "lt"],
  ["ml", "mt", "mw", "mv"],
  ["kg", "kz", "tj", "tm", "uz"],
  ["sd", "ss"],
  ["kr", "kp"]
];

/** Para cada bandeira: as clássicas com que se confunde, com peso (quantos grupos dividem). */
function buildPartners(nameWeight: number): ReadonlyMap<string, ReadonlyMap<string, number>> {
  const map = new Map<string, Map<string, number>>();
  const add = (groups: readonly (readonly string[])[], weight: number) => {
    for (const group of groups) {
      for (const a of group) {
        for (const b of group) {
          if (a === b) continue;
          const inner = map.get(a) ?? new Map<string, number>();
          inner.set(b, (inner.get(b) ?? 0) + weight);
          map.set(a, inner);
        }
      }
    }
  };
  add(FLAG_LOOKALIKES, 2);
  add(NAME_LOOKALIKES, nameWeight);
  return map;
}

// Quando as opções são nomes, o nome parecido (Áustria/Austrália) pesa mais que o desenho
const PARTNERS_FOR_NAMES = buildPartners(2.2);
const PARTNERS_FOR_FLAGS = buildPartners(0);

/** Parceiras clássicas de uma bandeira, da confusão mais forte para a mais fraca (empates sorteados). */
export function classicConfusions(code: string, focus: "name" | "flag" = "name"): string[] {
  const inner = (focus === "name" ? PARTNERS_FOR_NAMES : PARTNERS_FOR_FLAGS).get(code);
  if (!inner) return [];
  return [...inner.entries()]
    .filter(([, w]) => w > 0)
    .map(([c, w]) => ({ c, w: w + Math.random() * 0.5 }))
    .sort((a, b) => b.w - a.w)
    .map((x) => x.c);
}

// ---------- Distratores inteligentes ----------

export function shuffle<T>(arr: readonly T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function pickDistractors(
  targetCode: string,
  count: number,
  mode: "easy" | "smart",
  cards: CardsMap,
  poolCodes?: readonly string[],
  /** Bandeiras que a pessoa já confundiu com esta, da mais frequente para a menos: entram primeiro. */
  preferred?: readonly string[],
  /**
   * "name": opções são nomes (bandeira -> país), então o continente entrega a resposta;
   * pesa mais a vizinhança geográfica. "flag": opções são bandeiras; pesa mais o desenho.
   */
  focus: "name" | "flag" = "name"
): string[] {
  const target = FLAG_BY_CODE.get(targetCode);
  if (!target) return [];

  const targetGroups = new Set(target.g ?? []);
  const targetNeighbors = new Set(target.v);
  const indiscernible = new Set(getIndiscerniblePartners(targetCode));

  const candidates = (poolCodes ? poolCodes.map((c) => FLAG_BY_CODE.get(c)).filter(Boolean) as FlagCompact[] : FLAGS)
    .filter((f) => f.c !== targetCode && !indiscernible.has(f.c))
    .filter((f) => focus === "name" || cardPhase(cards[f.c]) !== "nova");

  // Cada candidato ganha pontos por ser uma opção plausível: parecido no desenho e/ou
  // vizinho no mapa. Assim as opções não se eliminam só pelo continente.
  const scored = candidates.map((cand) => {
    const sameGroup = (cand.g ?? []).some((g) => targetGroups.has(g));
    const isNeighbor = targetNeighbors.has(cand.c) || cand.v.includes(targetCode);
    const sameClass = cand.cl === target.cl;
    const sameSubregion = cand.sr === target.sr;
    const sameRegion = cand.r === target.r;
    const learned = cardPhase(cards[cand.c]) !== "nova";
    let score: number;
    if (mode === "smart") {
      const geo = focus === "name" ? 1.4 : 0.7;
      const look = focus === "flag" ? 1.4 : 1;
      score =
        look * ((sameGroup ? 5 : 0) + (isNeighbor ? 4 : 0) + (sameClass ? 1.5 : 0)) +
        geo * ((sameSubregion ? 3 : 0) + (sameRegion ? 2.5 : 0)) +
        (learned ? 1 : 0);
    } else {
      // Logo depois de apresentar uma bandeira nova: opções da mesma região, mas sem as
      // gêmeas visuais que a pessoa ainda não viu (isso fica para as revisões)
      if ((sameGroup || isNeighbor) && !learned) return { cand, score: -1 };
      score = (sameSubregion ? 3 : 0) + (sameRegion ? 2.5 : 0) + (learned ? 1.5 : 0) + (sameClass ? 0.5 : 0);
    }
    // Um pouco de sorte para as opções variarem entre uma vez e outra
    return { cand, score: score + Math.random() * 2 };
  });
  scored.sort((a, b) => b.score - a.score);
  const ranked = scored.map((x) => x.cand);

  const chosen: string[] = [];
  const candidatesByCode = new Set(ranked.map((flag) => flag.c));
  const blocked = new Set<string>(indiscernible);

  const take = (code: string) => {
    chosen.push(code);
    blocked.add(code);
    for (const p of getIndiscerniblePartners(code)) blocked.add(p);
  };
  const usable = (code: string) =>
    !blocked.has(code) && candidatesByCode.has(code);

  // 1) Até 2 confusões da própria pessoa, para treinar justamente o erro dela
  for (const code of preferred ?? []) {
    if (chosen.length >= Math.min(2, count)) break;
    if (usable(code)) take(code);
  }

  // 2) Confusões clássicas (Eslovênia com Eslováquia): pelo menos uma entra sempre que existir,
  // completando até 2 opções "difíceis". Logo depois de apresentar uma bandeira nova, só entram
  // parceiras que a pessoa já viu.
  const classic = classicConfusions(targetCode, focus).filter(
    (c) => usable(c) && (mode === "smart" || cardPhase(cards[c]) !== "nova")
  );
  const classicSlots = Math.max(1, (focus === "flag" ? count : Math.min(2, count)) - chosen.length);
  let classicsAdded = 0;
  for (const code of classic) {
    if (chosen.length >= count || classicsAdded >= classicSlots) break;
    if (usable(code)) {
      take(code);
      classicsAdded++;
    }
  }

  // 3) O resto pela pontuação de plausibilidade (desenho parecido e/ou mesma região)
  for (const cand of ranked) {
    if (chosen.length >= count) break;
    if (usable(cand.c)) take(cand.c);
  }

  return chosen;
}

// ---------- Planejamento de Sessão ----------

export type StudyStepKind = "intro" | "mc-name" | "mc-flag" | "type-name";

export interface StudyStep {
  uid: string;
  code: string;
  kind: StudyStepKind;
  options?: string[]; // Em mc-flag, a lista pode ser completada quando a pergunta chegar à tela.
  isNew?: boolean;
  isRetest?: boolean;
  familyId?: string;
}

/** Revalida as imagens no momento da pergunta, após as apresentações do próprio bloco. */
export function prepareImageQuestion(step: StudyStep, cards: CardsMap, preferred?: readonly string[]): StudyStep {
  if (step.kind !== "mc-flag") return step;

  const seen = (code: string) => cardPhase(cards[code]) !== "nova";
  if (step.options?.length === 4 && step.options.includes(step.code) && step.options.every(seen)) return step;

  if (seen(step.code)) {
    const distractors = pickDistractors(step.code, 3, "smart", cards, undefined, preferred, "flag");
    if (distractors.length === 3) return { ...step, options: shuffle([step.code, ...distractors]) };
  }

  const distractors = pickDistractors(step.code, 3, "smart", cards, undefined, preferred, "name");
  return { ...step, kind: "mc-name", options: shuffle([step.code, ...distractors]) };
}

export type SessionMode = "daily" | "extra-new" | "weak" | "family" | "stage" | "single";

export interface SessionPlanOptions {
  mode: SessionMode;
  newPerSession: number;
  preferTyping: boolean;
  nowMs: number;
  familyId?: string;
  stageId?: number;
  singleCode?: string;
  singleKind?: "mc-name" | "mc-flag";
  /** Confusões anteriores da pessoa: bandeira -> bandeiras com que ela já a trocou. */
  confusions?: Readonly<Record<string, readonly string[]>>;
  /** Palpites da pessoa, do mais frequente ao menos frequente. */
  suggested?: readonly string[];
}

/** Intercala retestes e apresentações, sem perguntar o mesmo país duas vezes seguidas. */
export function spaceStudySteps(steps: readonly StudyStep[], previous?: string): StudyStep[] {
  const remaining = [...steps];
  const spaced: StudyStep[] = [];
  for (let i = 0; i < steps.length; i++) {
    const next = remaining.findIndex((step) => step.code !== previous);
    if (next < 0) break;
    const [step] = remaining.splice(next, 1);
    spaced.push(step);
    previous = step.code;
  }
  return spaced;
}

export function selectNew(codes: readonly string[], cards: CardsMap, limit: number, suggested: readonly string[] = []) {
  const unseen = codes.filter((code) => cardPhase(cards[code]) === "nova");
  const priority = [...new Set(suggested)].filter((code) => unseen.includes(code)).slice(0, Math.min(2, limit));
  return [...priority, ...unseen.filter((code) => !priority.includes(code))].slice(0, limit);
}

export function buildStudyQueue(cards: CardsMap, opts: SessionPlanOptions): StudyStep[] {
  const { mode, newPerSession, preferTyping, nowMs } = opts;
  let seq = 1;
  const uid = (prefix: string, code: string) => `${prefix}-${code}-${seq++}`;

  const makeQuizStep = (
    code: string,
    card: CardState | undefined,
    forceMcKind?: "mc-name" | "mc-flag",
    poolCodes?: readonly string[],
    familyId?: string
  ): StudyStep => {
    const reps = card?.reps ?? 0;
    const isFresh = !card || (card.state === "aprendendo" && reps < 1);
    const distractorMode: "easy" | "smart" = isFresh ? "easy" : "smart";

    if (!forceMcKind && preferTyping && reps >= 2) {
      return { uid: uid("type", code), code, kind: "type-name", familyId };
    }

    const kind: "mc-name" | "mc-flag" =
      forceMcKind ?? (reps >= 1 && Math.random() < 0.4 ? "mc-flag" : "mc-name");
    const distractors = pickDistractors(
      code,
      3,
      distractorMode,
      cards,
      poolCodes,
      opts.confusions?.[code],
      kind === "mc-flag" ? "flag" : "name"
    );
    const options = shuffle([code, ...distractors]);
    return { uid: uid(kind, code), code, kind, options, familyId };
  };

  if (mode === "single" && opts.singleCode && FLAG_BY_CODE.has(opts.singleCode)) {
    const c = opts.singleCode;
    return [makeQuizStep(c, cards[c], opts.singleKind ?? "mc-name")];
  }

  if (mode === "family" && opts.familyId) {
    const fam = FAMILY_BY_ID.get(opts.familyId);
    if (!fam) return [];
    const steps: StudyStep[] = [];
    const members = shuffle(fam.membros);
    // Introduz apenas quem ainda é nova
    for (const c of members) {
      if (cardPhase(cards[c]) === "nova") {
        steps.push({ uid: uid("intro", c), code: c, kind: "intro", isNew: true, familyId: fam.id });
      }
    }
    for (const c of members) {
      steps.push(makeQuizStep(c, cards[c], "mc-name", undefined, fam.id));
    }
    for (const c of shuffle(members).slice(0, Math.min(4, members.length))) {
      steps.push(makeQuizStep(c, cards[c], "mc-flag", undefined, fam.id));
    }
    return spaceStudySteps(steps);
  }

  if (mode === "weak") {
    const weak = shuffle(FLAGS.filter((f) => {
      const c = cards[f.c];
      return c && c.t > 0 && (c.lapses > 0 || c.state === "aprendendo" || c.reps < 2 || memoryAt(c, nowMs) < 0.7);
    })).slice(0, 10);

    return weak.map((f) => makeQuizStep(f.c, cards[f.c]));
  }

  if (mode === "stage" && opts.stageId) {
    const stage = STAGES.find((s) => s.id === opts.stageId);
    if (!stage) return [];
    const stageFlags = stage.codigos;
    const dueInStage = shuffle(stageFlags.filter((c) => isDue(cards[c], nowMs))).slice(0, 6);
    const newInStage = selectNew(stageFlags, cards, newPerSession, opts.suggested);
    if (dueInStage.length === 0 && newInStage.length === 0) {
      // Prática livre na etapa
      return shuffle(stageFlags)
        .slice(0, 8)
        .map((c) => makeQuizStep(c, cards[c]));
    }
    return interleaveNewAndReviews(newInStage, dueInStage, cards, makeQuizStep, uid);
  }

  if (mode === "extra-new") {
    const nextNew = selectNew(FLAGS.map((f) => f.c), cards, newPerSession, opts.suggested);
    return interleaveNewAndReviews(nextNew, [], cards, makeQuizStep, uid);
  }

  // Modo padrão: "daily"
  const due = shuffle(FLAGS.filter((f) => isDue(cards[f.c], nowMs)))
    .slice(0, 10)
    .map((f) => f.c);

  const nextNew = selectNew(
    FLAGS.map((f) => f.c), cards,
    due.length >= 8 ? Math.max(2, Math.floor(newPerSession / 2)) : newPerSession, opts.suggested
  );

  // Mantém o estudo contínuo após ver todas. A prática livre dá prioridade a quem ainda está aprendendo.
  if (due.length === 0 && nextNew.length === 0) {
    const seen = shuffle(FLAGS.filter((f) => cards[f.c]?.t));
    const inProgress = seen.filter((f) => cardPhase(cards[f.c]) !== "dominada");
    const mastered = seen.filter((f) => cardPhase(cards[f.c]) === "dominada");
    const upcoming = shuffle([...inProgress, ...mastered].slice(0, 8));
    return upcoming.map(({ c }) => makeQuizStep(c, cards[c]));
  }

  return interleaveNewAndReviews(nextNew, due, cards, makeQuizStep, uid);
}

function interleaveNewAndReviews(
  newCodes: string[],
  reviewCodes: string[],
  cards: CardsMap,
  makeQuizStep: (code: string, card: CardState | undefined, force?: "mc-name" | "mc-flag") => StudyStep,
  uid: (prefix: string, code: string) => string
): StudyStep[] {
  const steps: StudyStep[] = [];
  const reviews = [...reviewCodes];

  // Começa com até 2 revisões para aquecer
  for (let i = 0; i < 2 && reviews.length > 0; i++) {
    const c = reviews.shift()!;
    steps.push(makeQuizStep(c, cards[c]));
  }

  // Apresenta novas bandeiras em pequenos blocos (2 por vez), intercalando com checagens e revisões
  for (let i = 0; i < newCodes.length; i += 2) {
    const batch = newCodes.slice(i, i + 2);
    for (const c of batch) {
      steps.push({ uid: uid("intro", c), code: c, kind: "intro", isNew: true });
    }
    if (reviews.length > 0) {
      const rev = reviews.shift()!;
      steps.push(makeQuizStep(rev, cards[rev]));
    }
    // Primeira checagem (bandeira -> país, distratores fáceis)
    for (const c of batch) {
      steps.push(makeQuizStep(c, undefined, "mc-name"));
    }
    if (reviews.length > 0) {
      const rev = reviews.shift()!;
      steps.push(makeQuizStep(rev, cards[rev]));
    }
  }

  // Revisões restantes
  for (const c of reviews) {
    steps.push(makeQuizStep(c, cards[c]));
  }

  // Reforço visual rápido (país -> bandeira) das novas bandeiras apresentadas
  for (const c of newCodes) {
    steps.push(makeQuizStep(c, { stability: 1, difficulty: 5, t: 1, n: 1, reps: 1, lapses: 0, state: "revisando" }, "mc-flag"));
  }

  return spaceStudySteps(steps);
}

/** 12 bandeiras de sondagem (2 por etapa, bem representativas) para o nivelamento rápido */
export const PLACEMENT_CODES: readonly string[] = [
  "jp", "za", // Etapa 1
  "tr", "gh", // Etapa 2
  "so", "pe", // Etapa 3
  "cz", "sn", // Etapa 4
  "tg", "kh", // Etapa 5
  "bw", "pw"  // Etapa 6
];

export function computeLocalDay(nowMs: number, tzOffsetMin = 180): string {
  // Virada às 4h da manhã para quem estuda de madrugada contar no mesmo dia
  const shifted = new Date(nowMs - (tzOffsetMin + 240) * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isConsecutiveDay(prevDay: string, currentDay: string): boolean {
  if (!prevDay || !currentDay || prevDay === currentDay) return false;
  const a = Date.parse(`${prevDay}T12:00:00Z`);
  const b = Date.parse(`${currentDay}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const diffDays = Math.round((b - a) / DAY_MS);
  return diffDays === 1;
}
