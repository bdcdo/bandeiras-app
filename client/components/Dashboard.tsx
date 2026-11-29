import { Link, useAuth, useNavigate } from "lakebed/client";
import { useEffect } from "preact/hooks";
import { FLAGS, TOTAL_FLAGS } from "../../shared/catalog";
import { countPhases, DEFAULT_SETTINGS, isDue, selectNew } from "../../shared/srs";
import { useAppState } from "../cache";
import { AccountAction } from "./AccountAction";
import { FlagImage, preloadFlags } from "./FlagImage";
import { Button, buttonClass } from "../ui/controls";
import { Heading, ProgressBar, Skeleton } from "../ui/feedback";

export function Dashboard() {
  const auth = useAuth();
  const navigate = useNavigate();
  const state = useAppState();
  // Adianta o download das primeiras bandeiras do estudo, para "Estudar" abrir com tudo pronto
  useEffect(() => {
    if (!state) return;
    const now = Date.now();
    const due = FLAGS.filter((f) => isDue(state.cards[f.c], now)).slice(0, 3);
    const fresh = selectNew(FLAGS.map((f) => f.c), state.cards, 3, state.suggested);
    preloadFlags([...due.map((f) => f.c), ...fresh], "xl");
  }, [state]);

  if (state === undefined) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10">
        <Skeleton className="h-64 rounded-2xl" />
      </div>
    );
  }

  const now = Date.now();
  const cards = state.cards;
  const stats = countPhases(cards, now);
  const settings = state.settings ?? DEFAULT_SETTINGS;

  const dueCount = FLAGS.filter((f) => isDue(cards[f.c], now)).length;
  const nextNew = selectNew(FLAGS.map((f) => f.c), cards, settings.newPerSession, state.suggested);
  const overallPct = (stats.learned / TOTAL_FLAGS) * 100;
  const goalDone = state.todayReviews >= settings.dailyGoal;

  const summary =
    dueCount > 0 && nextNew.length > 0
      ? `${dueCount} para revisar, ${nextNew.length} novas`
      : dueCount > 0
        ? `${dueCount} para revisar`
        : nextNew.length > 0
          ? `${nextNew.length} novas`
          : "Tudo em dia";

  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:py-12">
      {/* Bloco principal */}
      <section>
        <div className="flex min-h-[4.5rem] flex-wrap items-end gap-3">
          {nextNew.length > 0 ? (
            nextNew.map((code, i) => (
              <span key={code} className={i === 0 ? "" : "opacity-60"}>
                <FlagImage code={code} size={i === 0 ? "md" : "sm"} />
              </span>
            ))
          ) : (
            <span className="text-4xl">🌍</span>
          )}
        </div>

        <Heading size="hero" className="mt-6">
          {stats.learned === 0 ? "Vamos começar" : summary}
        </Heading>
        <p className="mt-2 text-stone-500">
          {stats.learned} de {TOTAL_FLAGS} bandeiras
          {state.streakDays > 1 ? `, ${state.streakDays} dias seguidos` : ""}
        </p>

        <ProgressBar label="Bandeiras aprendidas" percent={overallPct} className="mt-4" />

        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Button size="large" onClick={() => navigate("/estudar")}>
            Estudar
          </Button>
          <span className="text-sm text-stone-500">
            {goalDone
              ? `Hoje: ${state.todayReviews} · meta feita`
              : `Hoje: ${state.todayReviews} de ${settings.dailyGoal}`}
          </span>
        </div>

        {auth.isGuest ? (
          <div className="mt-6 flex flex-wrap items-center gap-3 text-sm text-stone-500">
            <span>Entre para salvar seu progresso.</span>
            <AccountAction className={buttonClass("outline", "compact")} />
          </div>
        ) : null}
      </section>

      <Link to="/ajustes" className="mt-12 inline-block py-3 text-sm text-stone-500 hover:underline">
        Ajustes
      </Link>
    </div>
  );
}
