import {
  CATALOG_EXTRAS,
  FAMILY_BY_ID,
  FLAG_BY_CODE,
  FLAGS,
  NEIGHBORHOODS,
  STAGES,
  type FamilyInfo,
  type FlagCompact
} from "./catalog";
import {
  cardPhase,
  getIndiscerniblePartners,
  isDue,
  memoryAt,
  type CardsMap,
  type CardState
} from "./cards";

export * from "./cards";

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
const NAME_NOTES = CATALOG_EXTRAS.nameNotes;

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
const FLAG_LOOKALIKES = CATALOG_EXTRAS.flagLookalikes;

/** Grupos de países cujos NOMES se confundem (útil quando as opções são nomes). */
const NAME_LOOKALIKES = CATALOG_EXTRAS.nameLookalikes;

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
  previousCode?: string;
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
    if (nextNew.length) return interleaveNewAndReviews(nextNew, [], cards, makeQuizStep, uid);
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
  if (nextNew.length === 0 && (due.length === 0 || (due.length === 1 && due[0] === opts.previousCode))) {
    const seen = shuffle(FLAGS.filter((f) => cards[f.c]?.t && f.c !== opts.previousCode));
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

