import { Link, useNavigate, useParams } from "lakebed/client";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { FAMILY_BY_ID, FLAG_BY_CODE } from "../../shared/catalog";
import { flagComparison, flagHook } from "../../shared/hooks";
import {
  applyReview,
  areIndiscernible,
  buildStudyQueue,
  DEFAULT_SETTINGS,
  getDistinctiveInfo,
  namesLookAlike,
  pickDistractors,
  prepareImageQuestion,
  resolveCountryInputDetailed,
  shuffle,
  spaceStudySteps,
  type CardsMap,
  type ReviewOutcome,
  type SessionMode,
  type StudyStep
} from "../../shared/srs";
import { enqueueAnswer, flushOutbox } from "../outbox";
import { readLocal, removeLocal, useAppState, useLocalKey, writeLocal } from "../cache";
import { FlagImage, preloadFlags } from "./FlagImage";

interface SavedQueue {
  queue: StudyStep[];
  index: number;
  at: number;
}

/** Uma fila salva mais velha que isso é descartada (as revisões já mudaram). */
const SAVED_QUEUE_MAX_AGE_MS = 3 * 60 * 60_000;

/** Quantas perguntas esperar antes de repetir uma bandeira errada. */
const RETEST_GAP = 6;
/** Tempo que o sinal de acerto fica na tela antes de ir para a próxima. */
const AUTO_ADVANCE_MS = 650;

interface FeedbackState {
  correct: boolean;
  typedText?: string;
  chosenCode?: string;
  note?: string;
}

const inputClass =
  "min-w-0 flex-1 rounded-full border border-stone-300 bg-white px-5 py-3 text-base text-stone-900 outline-none placeholder:text-stone-400 focus:border-stone-900";
/** Campo depois de acertar: a própria resposta fica verde, sem texto extra. */
const inputSolvedClass =
  "min-w-0 flex-1 rounded-full border border-emerald-600 bg-emerald-50 px-5 py-3 text-base font-medium text-emerald-900 outline-none";
const primaryBtn =
  "rounded-full bg-stone-900 px-6 py-3 text-sm font-semibold text-white transition hover:bg-stone-700 disabled:opacity-30";
const quietBtn = "text-sm text-stone-500 hover:text-stone-900";

export function StudySession({ forcedMode }: { forcedMode?: SessionMode }) {
  const params = useParams<{ mode?: string; stageId?: string; familyId?: string; code?: string }>();
  const navigate = useNavigate();

  const state = useAppState();
  const confusions = state?.confusions ?? {};

  const [round, setRound] = useState(0);
  const [queue, setQueue] = useState<StudyStep[] | null>(null);
  const [index, setIndex] = useState(0);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const [typed, setTyped] = useState("");
  const [fallbackToMc, setFallbackToMc] = useState<string[] | null>(null);
  const [sessionCards, setSessionCards] = useState<CardsMap>({});
  const [stats, setStats] = useState({ reviewed: 0, correct: 0, newLearned: 0 });
  const [done, setDone] = useState(false);
  // Soma de todos os blocos desta visita (o estudo contínuo emenda vários blocos)
  const [totals, setTotals] = useState({ reviewed: 0, correct: 0, newLearned: 0 });
  // Passo "intro": primeiro a pessoa tenta digitar; só vê a apresentação se não souber
  const [introRevealed, setIntroRevealed] = useState(false);
  const [introWrongGuess, setIntroWrongGuess] = useState<string | null>(null);
  const [introKnown, setIntroKnown] = useState<{ note?: string } | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const initializedKeyRef = useRef<string | null>(null);
  const advancedUid = useRef<string | null>(null);
  const drills = useRef<Record<string, { left: number; partner?: string }>>({});
  const carriedRetests = useRef<{ step: StudyStep; gapLeft: number }[]>([]);

  const mode: SessionMode =
    forcedMode ?? (params.mode === "extra-new" || params.mode === "weak" ? params.mode : "daily");
  const stageId = params.stageId ? Number(params.stageId) : undefined;
  const familyId = params.familyId;
  const singleCode = params.code;
  const sessionKey = `${mode}|${stageId ?? ""}|${familyId ?? ""}|${singleCode ?? ""}|${round}`;
  // Onde a fila em andamento fica guardada, para recarregar a página sem trocar a pergunta
  const savedQueueKey = useLocalKey(`session:${mode}|${stageId ?? ""}|${familyId ?? ""}|${singleCode ?? ""}`);

  useEffect(() => () => { void flushOutbox(); }, [mode, stageId, familyId, singleCode]);

  // Monta a fila quando o estado chega ou quando a rodada/rota muda
  useEffect(() => {
    if (!state) return;
    if (initializedKeyRef.current === sessionKey) return;
    initializedKeyRef.current = sessionKey;
    const settings = state.settings ?? DEFAULT_SETTINGS;
    // Usa as cartas mais recentes conhecidas localmente (as gravações rodam em segundo plano)
    const cards = round > 0 ? { ...state.cards, ...sessionCards } : state.cards;

    // Recarregou a página no meio do estudo: retoma a mesma fila, na mesma pergunta
    const saved = round === 0 && savedQueueKey ? readLocal<SavedQueue>(savedQueueKey) : undefined;
    if (saved && Date.now() - saved.at < SAVED_QUEUE_MAX_AGE_MS && saved.index < saved.queue.length) {
      setSessionCards({ ...cards });
      carriedRetests.current = [];
      drills.current = {};
      const previous = saved.queue[saved.index - 1]?.code;
      const remaining = spaceStudySteps(saved.queue.slice(saved.index), previous);
      setQueue(remaining);
      setIndex(0);
      resetStep();
      setStats({ reviewed: 0, correct: 0, newLearned: 0 });
      setTotals({ reviewed: 0, correct: 0, newLearned: 0 });
      setDone(remaining.length === 0);
      return;
    }

    const built = buildStudyQueue(cards, {
      mode,
      newPerSession: settings.newPerSession,
      preferTyping: settings.preferTyping,
      nowMs: Date.now(),
      stageId,
      familyId,
      singleCode,
      singleKind: round % 2 ? "mc-flag" : "mc-name",
      suggested: state.suggested,
      confusions
    });
    setSessionCards({ ...cards });
    carriedRetests.current = [];
    drills.current = {};
    setQueue(built);
    setIndex(0);
    resetStep();
    setStats({ reviewed: 0, correct: 0, newLearned: 0 });
    setTotals({ reviewed: 0, correct: 0, newLearned: 0 });
    setDone(built.length === 0);
  }, [state, sessionKey]);

  const queuedStep = queue && !done ? queue[index] : undefined;
  // Usa o conjunto de bandeiras vistas quando a pergunta entra na tela e mantém as opções fixas.
  const currentStep = useMemo(() => {
    if (!queuedStep) return undefined;
    return prepareImageQuestion(queuedStep, sessionCards, confusions[queuedStep.code]);
  }, [queuedStep]);
  const flag = currentStep ? FLAG_BY_CODE.get(currentStep.code) : undefined;

  // Guarda a fila e a próxima pergunta ainda não respondida
  useEffect(() => {
    if (!savedQueueKey || !queue) return;
    if (done) {
      removeLocal(savedQueueKey);
      return;
    }
    const answered = Boolean(feedback || introKnown || introRevealed);
    const next = answered ? index + 1 : index;
    if (next >= queue.length) removeLocal(savedQueueKey);
    else {
      const savedQueue = !answered && currentStep && currentStep !== queuedStep
        ? [...queue.slice(0, index), currentStep, ...queue.slice(index + 1)]
        : queue;
      writeLocal(savedQueueKey, { queue: savedQueue, index: next, at: Date.now() } satisfies SavedQueue);
    }
  }, [savedQueueKey, queue, index, feedback, introKnown, introRevealed, done, currentStep]);

  useEffect(() => {
    if (
      (currentStep?.kind === "type-name" && !fallbackToMc && !feedback) ||
      (currentStep?.kind === "intro" && !introRevealed && !introKnown)
    ) {
      if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
        inputRef.current?.focus({ preventScroll: true });
      }
    }
  }, [currentStep?.uid, fallbackToMc, feedback, introRevealed, introKnown]);

  useEffect(() => {
    if (window.matchMedia("(pointer: coarse)").matches) window.scrollTo(0, 0);
  }, [currentStep?.uid]);

  // Pré-carrega as bandeiras das próximas perguntas (inclui as opções de "qual é a bandeira")
  useEffect(() => {
    if (!queue) return;
    const big: string[] = [];
    const options: string[] = [];
    for (const st of queue.slice(index, index + 5)) {
      const step = st === queuedStep ? currentStep : st;
      if (step?.kind === "mc-flag" && step.options) options.push(...step.options);
      else if (step) big.push(step.code);
    }
    preloadFlags(big, "xl");
    preloadFlags(options, "md");
  }, [queue, index, currentStep]);

  // Nova pergunta na tela: libera o avanço de novo
  useEffect(() => {
    advancedUid.current = null;
  }, [currentStep?.uid, index]);

  // Acertou: mostra o sinal verde e segue sozinho. Com nota (bandeiras gêmeas), espera a pessoa ler.
  useEffect(() => {
    const autoNext = (feedback?.correct && !feedback.note) || (introKnown && !introKnown.note);
    if (!autoNext) return;
    const timer = setTimeout(() => advance(), AUTO_ADVANCE_MS);
    return () => clearTimeout(timer);
  }, [feedback, introKnown]);

  // Atalhos: 1-4 escolhem, Enter continua
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!currentStep || done) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const waitingContinue =
        feedback || (currentStep.kind === "intro" && (introRevealed || introKnown));
      if (waitingContinue) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          advance();
        }
        return;
      }
      const opts = currentStep.kind === "type-name" ? fallbackToMc : currentStep.options;
      if (opts && currentStep.kind !== "intro") {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < opts.length) {
          e.preventDefault();
          handleChoice(opts[idx]);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (!state || queue === null) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16">
        <div className="mx-auto h-52 w-80 max-w-full animate-pulse rounded-xl bg-stone-100" />
      </div>
    );
  }

  const settings = state.settings ?? DEFAULT_SETTINGS;
  const continuous = mode === "daily" || mode === "extra-new";
  const goalPct = Math.min(100, (state.todayReviews / Math.max(1, settings.dailyGoal)) * 100);

  const sessionTitle =
    mode === "family" && familyId
      ? FAMILY_BY_ID.get(familyId)?.nome ?? familyId
        : mode === "weak"
          ? "Reforço"
          : mode === "single" && singleCode
            ? FLAG_BY_CODE.get(singleCode)?.n ?? singleCode
            : "";

  /** Grava a resposta sem bloquear a tela: atualiza na hora e põe na fila de envio em lote. */
  function saveAnswer(code: string, outcome: ReviewOutcome, answerCode?: string) {
    const answer = enqueueAnswer({ code, outcome, answerCode });
    setSessionCards((prev) => ({ ...prev, [code]: applyReview(prev[code], outcome, answer.at) }));
  }

  function resetStep() {
    setFeedback(null);
    setTyped("");
    setFallbackToMc(null);
    setIntroRevealed(false);
    setIntroWrongGuess(null);
    setIntroKnown(null);
  }

  function identicalNote(a: string, b: string) {
    return `${FLAG_BY_CODE.get(a)?.n} e ${FLAG_BY_CODE.get(b)?.n} têm bandeiras praticamente iguais, então vale.`;
  }

  function revealIntroduction(code: string, guessed?: string) {
    if (guessed !== undefined) {
      enqueueAnswer({ code, outcome: "mistake", answerCode: resolveCountryInputDetailed(guessed)?.code });
    }
    if (!sessionCards[code]) {
      saveAnswer(code, "introduced");
      setStats((s) => ({ ...s, newLearned: s.newLearned + 1 }));
    }
    setIntroWrongGuess(guessed ?? null);
    setIntroRevealed(true);
  }

  function handleIntroGuess(e: Event) {
    e.preventDefault();
    if (!currentStep || introKnown) return;
    const raw = typed.trim();
    if (!raw) return;
    const code = currentStep.code;
    const match = resolveCountryInputDetailed(raw);
    const resolved = match?.code;
    // Nome antigo ou popular (Tchecoslováquia, Holanda) conta como erro, com explicação
    const exact = resolved === code && !match?.note;
    const twin = Boolean(resolved && resolved !== code && areIndiscernible(resolved, code));
    if (!exact && !twin) {
      revealIntroduction(code, raw);
      return;
    }
    saveAnswer(code, "known");
    setStats((s) => ({ ...s, newLearned: s.newLearned + 1 }));
    // Já conhece: tira os próximos passos dessa bandeira desta rodada
    setQueue((prev) =>
      prev ? [...prev.slice(0, index + 1), ...prev.slice(index + 1).filter((st) => st.code !== code)] : prev
    );
    setIntroKnown({ note: twin && resolved ? identicalNote(code, resolved) : undefined });
  }

  function grade(target: string, isRight: boolean, outcome: ReviewOutcome, answerCode?: string) {
    const wasNew = !sessionCards[target];
    saveAnswer(target, outcome, isRight ? undefined : answerCode);
    setStats((s) => ({
      reviewed: s.reviewed + 1,
      correct: s.correct + (isRight ? 1 : 0),
      newLearned: s.newLearned + (wasNew ? 1 : 0)
    }));
    updateDrill(target, isRight, answerCode);
  }

  /**
   * Insiste no erro até a pessoa mostrar que pegou a diferença: depois de errar, a bandeira
   * precisa ser acertada 2 vezes seguidas em retestes espaçados (3 se errar de novo no meio),
   * alternando "qual é o país" e "qual é a bandeira", sempre com a bandeira trocada entre as
   * opções. A bandeira trocada também volta uma vez, com a certa entre as opções, para treinar
   * o par nos dois sentidos.
   */
  function updateDrill(target: string, isRight: boolean, answerCode?: string) {
    const drill = drills.current[target];
    if (!isRight) {
      const partner =
        answerCode && answerCode !== target && FLAG_BY_CODE.has(answerCode) && !areIndiscernible(answerCode, target)
          ? answerCode
          : drill?.partner;
      drills.current[target] = { left: drill ? 3 : 2, partner };
      queueRetest(target, partner, "mc-name", RETEST_GAP);
      if (partner && sessionCards[partner] && !drills.current[partner]) {
        drills.current[partner] = { left: 1, partner: target };
        queueRetest(partner, target, "mc-flag", RETEST_GAP + 3);
      }
      return;
    }
    if (!drill || !currentStep?.isRetest) return;
    drill.left -= 1;
    if (drill.left > 0) {
      queueRetest(target, drill.partner, currentStep.kind === "mc-name" ? "mc-flag" : "mc-name", RETEST_GAP + 2);
    } else {
      delete drills.current[target];
    }
  }

  function handleChoice(chosenCode: string | null) {
    if (!currentStep || feedback) return;
    const target = currentStep.code;
    const isRight = chosenCode !== null && (chosenCode === target || areIndiscernible(chosenCode, target));
    const outcome = !isRight ? "wrong" : currentStep.kind === "mc-flag" ? "correct" : "mc_correct";
    grade(target, isRight, outcome, chosenCode ?? undefined);
    setFeedback({ correct: isRight, chosenCode: chosenCode ?? undefined });
  }

  function handleTypingSubmit(e: Event) {
    e.preventDefault();
    if (!currentStep || feedback) return;
    const raw = typed.trim();
    if (!raw) return;
    const target = currentStep.code;
    const match = resolveCountryInputDetailed(raw);
    const resolved = match?.code;
    const twin = Boolean(resolved && resolved !== target && areIndiscernible(resolved, target));
    // Nome antigo ou popular (Tchecoslováquia, Holanda) conta como erro, com explicação
    const isRight = (resolved === target && !match?.note) || twin;
    grade(target, isRight, isRight ? "correct" : "wrong", resolved);
    setFeedback({
      correct: isRight,
      typedText: raw,
      chosenCode: !isRight && resolved !== target ? resolved : undefined,
      // Nome antigo ou popular (Tchecoslováquia, Holanda...): explica o nome usado hoje
      note: twin && resolved ? identicalNote(target, resolved) : match?.note
    });
  }

  /**
   * Repete a bandeira errada RETEST_GAP perguntas depois, com a bandeira que a pessoa
   * marcou entre as opções. Se o bloco acabar antes, o reteste passa para o próximo bloco
   * mantendo a distância.
   */
  function queueRetest(
    code: string,
    partner?: string,
    kind: "mc-name" | "mc-flag" = "mc-name",
    gap: number = RETEST_GAP
  ) {
    const preferred = [...(partner ? [partner] : []), ...(confusions[code] ?? [])];
    const distractors = pickDistractors(
      code,
      3,
      "smart",
      sessionCards,
      undefined,
      preferred,
      kind === "mc-flag" ? "flag" : "name"
    );
    const retest: StudyStep = {
      uid: `retest-${kind}-${code}-${Date.now()}`,
      code,
      kind,
      options: shuffle([code, ...distractors]),
      isRetest: true
    };
    setQueue((prev) => {
      if (!prev) return prev;
      if (prev.slice(index + 1).some((s) => s.code === code && s.isRetest)) return prev;
      const at = index + 1 + gap;
      if (at <= prev.length) return [...prev.slice(0, at), retest, ...prev.slice(at)];
      if (!carriedRetests.current.some((c) => c.step.code === code)) {
        carriedRetests.current.push({ step: retest, gapLeft: at - prev.length });
      }
      return prev;
    });
  }

  /** Encaixa no bloco novo os retestes que não couberam no anterior. */
  function withCarriedRetests(next: StudyStep[]): StudyStep[] {
    const out = [...next];
    for (const { step, gapLeft } of carriedRetests.current.sort((a, b) => b.gapLeft - a.gapLeft)) {
      out.splice(Math.min(out.length, Math.max(0, gapLeft)), 0, step);
    }
    carriedRetests.current = [];
    return out;
  }

  function advance() {
    if (!queue || !currentStep) return;
    // Evita pular duas perguntas quando o avanço automático e o Enter chegam juntos
    if (advancedUid.current === currentStep.uid) return;
    advancedUid.current = currentStep.uid;
    const nextSteps = spaceStudySteps(queue.slice(index + 1), currentStep.code);
    resetStep();
    if (nextSteps.length) {
      setQueue([...queue.slice(0, index + 1), ...nextSteps]);
      setIndex(index + 1);
      return;
    }
    flushStats();
    // Estudo do dia e "novas" emendam o próximo bloco.
    if (continuous) {
      const next = buildStudyQueue({ ...state?.cards, ...sessionCards }, {
        mode,
        newPerSession: settings.newPerSession,
        preferTyping: settings.preferTyping,
        nowMs: Date.now(),
        suggested: state?.suggested,
        confusions
      });
      const spaced = spaceStudySteps(withCarriedRetests(next), currentStep.code);
      if (spaced.length) {
        setQueue(spaced);
        setIndex(0);
        return;
      }
    }
    void flushOutbox();
    setDone(true);
  }

  /** Soma o bloco concluído ao total da visita e zera o contador do bloco. */
  function flushStats() {
    if (stats.reviewed > 0 || stats.newLearned > 0) {
      setTotals((t) => ({ reviewed: t.reviewed + stats.reviewed, correct: t.correct + stats.correct, newLearned: t.newLearned + stats.newLearned }));
    }
    setStats({ reviewed: 0, correct: 0, newLearned: 0 });
  }

  // Tela de conclusão
  if (done) {
    const sum = {
      reviewed: totals.reviewed + stats.reviewed,
      correct: totals.correct + stats.correct,
      newLearned: totals.newLearned + stats.newLearned
    };
    const empty = sum.reviewed === 0 && sum.newLearned === 0;
    const pct = sum.reviewed > 0 ? Math.round((sum.correct / sum.reviewed) * 100) : 100;
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center">
        <h1 className="text-3xl font-semibold tracking-tight text-stone-900">
          {empty ? "Nada para estudar aqui agora" : "Rodada feita"}
        </h1>
        {!empty ? (
          <p className="mt-3 text-stone-500">
            {pct}% de acerto
            {sum.newLearned > 0
              ? `, ${sum.newLearned} ${sum.newLearned === 1 ? "nova" : "novas"}`
              : ""}
          </p>
        ) : null}
        <div className="mt-10 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => {
              setQueue(null);
              setDone(false);
              setRound((r) => r + 1);
            }}
            className={primaryBtn}
          >
            Outra rodada
          </button>
          <Link
            to="/"
            className="rounded-full border border-stone-300 px-6 py-3 text-sm font-semibold text-stone-900 hover:bg-stone-50"
          >
            Início
          </Link>
        </div>
      </div>
    );
  }

  if (!currentStep || !flag) return null;

  const progressPct = continuous
    ? goalPct
    : ((index + (feedback ? 1 : 0)) / Math.max(1, queue.length)) * 100;
  const mcOptions = currentStep.kind === "type-name" ? fallbackToMc : currentStep.options;
  const solved = Boolean(feedback?.correct || introKnown);
  const showFlagPrompt = currentStep.kind !== "mc-flag";
  const skipped = Boolean(feedback && !feedback.correct && !feedback.chosenCode && !feedback.typedText);
  const typingPrompt =
    (currentStep.kind === "intro" && !introRevealed) ||
    (currentStep.kind === "type-name" && !fallbackToMc && (!feedback || feedback.correct));

  return (
    <div className="mx-auto max-w-xl px-4 py-6 sm:py-10">
      {/* Topo */}
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => {
            flushStats();
            navigate("/");
          }}
          aria-label="Sair"
          className="-ml-2 rounded-full px-2 py-1 text-lg leading-none text-stone-400 hover:text-stone-900"
        >
          ✕
        </button>
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-stone-100">
          <div
            className="h-full rounded-full bg-stone-900 transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
        {continuous ? (
          <span className="text-sm tabular-nums text-stone-500">
            {state.todayReviews >= settings.dailyGoal
              ? `${state.todayReviews} hoje`
              : `${state.todayReviews}/${settings.dailyGoal}`}
          </span>
        ) : sessionTitle ? (
          <span className="hidden max-w-[10rem] truncate text-sm text-stone-500 sm:block">{sessionTitle}</span>
        ) : null}
      </div>

      <div className={typingPrompt ? "mt-4 sm:mt-14" : "mt-10 sm:mt-14"}>
        {/* Bandeira em destaque */}
        {showFlagPrompt ? (
          <div className="flex justify-center">
            <FlagImage
              code={flag.c}
              size={typingPrompt ? "prompt" : "xl"}
              className={`rounded-md transition-shadow duration-200 ${
                // Ao acertar digitando, o campo verde já basta; o contorno fica só na múltipla escolha
                solved && currentStep.kind === "mc-name" ? "ring-4 ring-emerald-500 ring-offset-4 ring-offset-white" : ""
              }`}
            />
          </div>
        ) : null}

        {/* Bandeira nova: tenta adivinhar */}
        {currentStep.kind === "intro" && !introRevealed ? (
          <form className="mt-4 sm:mt-10" onSubmit={handleIntroGuess}>
            <div className="flex gap-2">
              <input
                ref={inputRef}
                type="text"
                aria-label="País"
                enterKeyHint="go"
                autoComplete="off"
                autoCorrect="off"
                spellcheck={false}
                placeholder="País"
                value={typed}
                readOnly={solved}
                onInput={(e) => setTyped(e.currentTarget.value)}
                className={solved ? inputSolvedClass : inputClass}
              />
              <AnswerButton solved={solved} disabled={!typed.trim()} />
            </div>
            <div className={`mt-4 text-center ${solved ? "invisible" : ""}`}>
              <button
                type="button"
                onClick={() => {
                  setTyped("");
                  revealIntroduction(flag.c);
                }}
                className={quietBtn}
              >
                Não sei
              </button>
            </div>
          </form>
        ) : null}

        {/* Já conhecia */}
        {currentStep.kind === "intro" && introKnown ? (
          introKnown.note ? <Correct note={introKnown.note} onNext={advance} /> : null
        ) : null}

        {/* Apresentação */}
        {currentStep.kind === "intro" && !introKnown && introRevealed ? (
          <div className="mt-8 text-center">
            <h1 className="text-3xl font-semibold tracking-tight text-stone-900">{flag.n}</h1>
            <Explain
              target={flag.c}
              typed={introWrongGuess ?? undefined}
              wrongCode={introWrongGuess ? resolveCountryInputDetailed(introWrongGuess)?.code : undefined}
              note={introWrongGuess ? resolveCountryInputDetailed(introWrongGuess)?.note : undefined}
            />
            <button type="button" onClick={advance} className={`${primaryBtn} mt-8`}>
              Continuar
            </button>
          </div>
        ) : null}

        {/* País -> bandeira */}
        {currentStep.kind === "mc-flag" && currentStep.options ? (
          <div>
            <h1 className="text-center text-3xl font-semibold tracking-tight text-stone-900">{flag.n}</h1>
            {(!feedback || feedback.correct) ? (
              <div className="mt-8 grid grid-cols-2 gap-3">
                {currentStep.options.map((code, i) => {
                  const isTarget = code === flag.c || areIndiscernible(code, flag.c);
                  const style = !feedback
                    ? "border-stone-200 hover:border-stone-900"
                    : isTarget
                      ? "border-emerald-600 ring-2 ring-emerald-600/20"
                      : "border-stone-100 opacity-40";
                  return (
                    <button
                      key={code}
                      type="button"
                      disabled={Boolean(feedback)}
                      onClick={() => handleChoice(code)}
                      className={`flex items-center justify-center rounded-2xl border-2 p-4 transition sm:p-6 ${style}`}
                    >
                      <FlagImage code={code} size="md" alt={`Opção ${i + 1}`} />
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Bandeira -> país (opções) */}
        {(currentStep.kind === "mc-name" || (currentStep.kind === "type-name" && fallbackToMc)) &&
        mcOptions && (!feedback || feedback.correct) ? (
          <div className="mt-10 grid gap-2.5 sm:grid-cols-2">
            {mcOptions.map((code) => {
              const opt = FLAG_BY_CODE.get(code);
              if (!opt) return null;
              const isTarget = code === flag.c || areIndiscernible(code, flag.c);
              const style = !feedback
                ? "border-stone-200 text-stone-900 hover:border-stone-900"
                : isTarget
                  ? "border-emerald-600 bg-emerald-50 text-emerald-900"
                  : "border-stone-100 text-stone-300";
              return (
                <button
                  key={code}
                  type="button"
                  disabled={Boolean(feedback)}
                  onClick={() => handleChoice(code)}
                  className={`rounded-2xl border-2 px-4 py-3.5 text-left font-medium transition ${style}`}
                >
                  {opt.n}
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Digitar o nome */}
        {currentStep.kind === "type-name" && !fallbackToMc && (!feedback || feedback.correct) ? (
          <form className="mt-4 sm:mt-10" onSubmit={handleTypingSubmit}>
            <div className="flex gap-2">
              <input
                ref={inputRef}
                type="text"
                aria-label="País"
                enterKeyHint="go"
                autoComplete="off"
                autoCorrect="off"
                spellcheck={false}
                placeholder="País"
                value={typed}
                readOnly={solved}
                onInput={(e) => setTyped(e.currentTarget.value)}
                className={solved ? inputSolvedClass : inputClass}
              />
              <AnswerButton solved={solved} disabled={!typed.trim()} />
            </div>
            <div className={`mt-4 flex justify-center gap-6 ${solved ? "invisible" : ""}`}>
              <button
                type="button"
                onClick={() =>
                  setFallbackToMc(
                    shuffle([flag.c, ...pickDistractors(flag.c, 3, "smart", sessionCards, undefined, confusions[flag.c])])
                  )
                }
                className={quietBtn}
              >
                Ver opções
              </button>
              <button type="button" onClick={() => handleChoice(null)} className={quietBtn}>
                Não sei
              </button>
            </div>
          </form>
        ) : null}

        {/* "Não sei" nas questões de escolha */}
        {(currentStep.kind === "mc-name" || currentStep.kind === "mc-flag" || fallbackToMc) && !feedback ? (
          <div className="mt-5 text-center">
            <button type="button" onClick={() => handleChoice(null)} className={quietBtn}>
              Não sei
            </button>
          </div>
        ) : null}

        {/* Resultado */}
        {feedback ? (
          feedback.correct ? (
            feedback.note ? <Correct note={feedback.note} onNext={advance} /> : null
          ) : (
            <Result
              skipped={skipped}
              title={currentStep.kind === "mc-flag" ? "Veja a bandeira" : `É ${flag.n}.`}
              onNext={advance}
            >
              <Explain
                target={flag.c}
                wrongCode={feedback.chosenCode}
                typed={feedback.typedText}
                note={feedback.note}
                showTarget={currentStep.kind === "mc-flag"}
              />
            </Result>
          )
        ) : null}
      </div>
    </div>
  );
}

/** Acerto com algo a explicar (bandeiras gêmeas): a nota e o botão para seguir. */
function Correct({ note, onNext }: { note: string; onNext: () => void }) {
  return (
    <div className="mt-6 text-center">
      <p className="mx-auto max-w-sm text-sm text-stone-600">{note}</p>
      <button type="button" onClick={onNext} className={`${primaryBtn} mt-6`}>
        Continuar
      </button>
    </div>
  );
}

/** Botão OK que, no acerto, vira um check verde no mesmo lugar. */
function AnswerButton({ solved, disabled }: { solved: boolean; disabled: boolean }) {
  if (solved) {
    return (
      <span
        role="status"
        aria-label="Certo"
        className="flex items-center justify-center rounded-full bg-emerald-600 px-6 py-3 text-white"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    );
  }
  return (
    <button type="submit" disabled={disabled} className={primaryBtn}>
      OK
    </button>
  );
}

function Result({
  skipped,
  title,
  onNext,
  children
}: {
  skipped: boolean;
  title: string;
  onNext: () => void;
  children?: ComponentChildren;
}) {
  return (
    <div className="mt-8 text-center">
      <p className={`text-xl font-semibold ${skipped ? "text-stone-900" : "text-rose-700"}`}>
        {title}
      </p>
      {children}
      <button type="button" onClick={onNext} className={`${primaryBtn} mt-8`}>
        Continuar
      </button>
    </div>
  );
}

function Explain({
  target,
  wrongCode,
  typed,
  note,
  showTarget = false
}: {
  target: string;
  wrongCode?: string;
  typed?: string;
  note?: string;
  showTarget?: boolean;
}) {
  const other = wrongCode && wrongCode !== target ? wrongCode : undefined;
  const comparison = other ? flagComparison(target, other) : undefined;
  const info = getDistinctiveInfo(target, other);
  const targetClue = comparison?.[0] ?? (info?.otherTrait ? info.targetTrait : flagHook(target) ?? info?.targetTrait);
  const otherClue = comparison?.[1] ?? info?.otherTrait ?? (other ? flagHook(other) : undefined);
  return (
    <div className="mx-auto max-w-md">
      {showTarget ? <FlagImage code={target} size="md" className="mt-4" /> : null}
      {targetClue ? <p className="mt-3 text-lg leading-snug text-stone-800">{targetClue}</p> : null}
      {other ? (
        <div className="mt-5 flex items-center gap-4 rounded-xl bg-stone-50 px-4 py-3 text-left">
          <FlagImage code={other} size="md" className="w-24 shrink-0 sm:w-28" />
          <div className="min-w-0">
            <p className="text-sm text-stone-600">Sua resposta</p>
            <p className="text-base font-semibold text-stone-900">{FLAG_BY_CODE.get(other)?.n}</p>
            {otherClue ? <p className="mt-1 text-base leading-snug text-stone-600">{otherClue}</p> : null}
            {!comparison && namesLookAlike(target, other) ? (
              <p className="mt-1 text-sm text-stone-600">Nomes parecidos.</p>
            ) : null}
          </div>
        </div>
      ) : typed ? (
        <p className="mt-4 wrap-break-word text-base text-stone-600 line-through">{typed}</p>
      ) : null}
      {note ? <p className="mt-4 text-base text-stone-600">{note}</p> : null}
    </div>
  );
}
