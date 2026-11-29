import { useAuth, useNavigate } from "lakebed/client";
import { useEffect, useState } from "preact/hooks";
import { FLAGS, TOTAL_FLAGS } from "../../shared/catalog";
import { countPhases, DEFAULT_SETTINGS, isDue, selectNew } from "../../shared/srs";
import { client } from "../api";
import { useAppState } from "../cache";
import { AccountAction } from "./AccountAction";
import { clearOutbox } from "../outbox";
import { FlagImage, preloadFlags } from "./FlagImage";

export function Dashboard() {
  const auth = useAuth();
  const navigate = useNavigate();
  const state = useAppState();
  const updateSettings = client.useMutation("updateSettings");
  const resetAllProgress = client.useMutation("resetAllProgress");
  const [showSettings, setShowSettings] = useState(false);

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
        <div className="h-64 animate-pulse rounded-2xl bg-stone-100" />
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

        <h1 className="mt-6 text-3xl font-semibold tracking-tight text-stone-900 sm:text-4xl">
          {stats.learned === 0 ? "Vamos começar" : summary}
        </h1>
        <p className="mt-2 text-stone-500">
          {stats.learned} de {TOTAL_FLAGS} bandeiras
          {state.streakDays > 1 ? `, ${state.streakDays} dias seguidos` : ""}
        </p>

        <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-stone-100">
          <div className="h-full rounded-full bg-stone-900" style={{ width: `${overallPct}%` }} />
        </div>

        <div className="mt-8 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => navigate("/estudar")}
            className="rounded-full bg-stone-900 px-7 py-3.5 text-base font-semibold text-white transition hover:bg-stone-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
          >
            Estudar
          </button>
          <span className="text-sm text-stone-500">
            {goalDone
              ? "Meta de hoje feita"
              : `Hoje: ${state.todayReviews} de ${settings.dailyGoal}`}
          </span>
        </div>

        {auth.isGuest ? (
          <div className="mt-6 flex flex-wrap items-center gap-3 text-sm text-stone-500">
            <span>Entre para salvar seu progresso.</span>
            <AccountAction className="rounded-full border border-stone-300 px-3.5 py-1.5 text-sm font-medium text-stone-900 hover:bg-stone-50" />
          </div>
        ) : null}
      </section>

      {/* Ajustes */}
      <section className="mt-10">
        <button
          type="button"
          onClick={() => setShowSettings((v) => !v)}
          className="text-sm font-medium text-stone-500 hover:text-stone-900"
        >
          {showSettings ? "Fechar ajustes" : "Ajustes"}
        </button>

        {showSettings ? (
          <div className="mt-4 space-y-4 text-sm">
            <label className="flex items-center justify-between gap-4">
              <span className="text-stone-700">Novas por rodada</span>
              <select
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5"
                value={settings.newPerSession}
                onChange={(e) => void updateSettings({ newPerSession: Number(e.currentTarget.value) })}
              >
                {[2, 3, 4, 5, 6, 8].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center justify-between gap-4">
              <span className="text-stone-700">Meta diária</span>
              <select
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5"
                value={settings.dailyGoal}
                onChange={(e) => void updateSettings({ dailyGoal: Number(e.currentTarget.value) })}
              >
                {[8, 12, 20, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} respostas
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center justify-between gap-4">
              <span className="text-stone-700">Digitar nas revisões</span>
              <input
                checked={settings.preferTyping}
                className="h-4 w-4 accent-stone-900"
                type="checkbox"
                onChange={(e) => void updateSettings({ preferTyping: e.currentTarget.checked })}
              />
            </label>
            <div className="flex items-center justify-between gap-4 border-t border-stone-100 pt-4">
              <button
                type="button"
                onClick={async () => {
                  if (!window.confirm("Zerar todo o progresso?")) return;
                  try {
                    const { resetAt } = await resetAllProgress();
                    clearOutbox(resetAt);
                  } catch {
                    window.alert("Não foi possível zerar o progresso. Tente novamente.");
                  }
                }}
                className="text-rose-700 hover:underline"
              >
                Zerar progresso
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
