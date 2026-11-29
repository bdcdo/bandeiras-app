import { Link, useNavigate } from "lakebed/client";
import { useMemo, useState } from "preact/hooks";
import {
  FAMILIES,
  FAMILY_BY_ID,
  FLAG_BY_CODE,
  FLAGS,
  type FlagCompact
} from "../../shared/catalog";
import {
  cardPhase,
  formatIntervalPt,
  normalizarRotulo,
  type CardPhase
} from "../../shared/srs";
import { flagHook } from "../../shared/hooks";
import { client } from "../api";
import { useAppState } from "../cache";
import { FlagImage } from "./FlagImage";

const PHASE_META: Record<CardPhase, { label: string; dot: string }> = {
  nova: { label: "Nova", dot: "bg-stone-200" },
  aprendendo: { label: "Aprendendo", dot: "bg-amber-400" },
  revisando: { label: "Revisando", dot: "bg-sky-500" },
  dominada: { label: "Dominada", dot: "bg-emerald-600" }
};

const PHASES: CardPhase[] = ["nova", "aprendendo", "revisando", "dominada"];

export function AtlasView() {
  const navigate = useNavigate();
  const state = useAppState();
  const recordReview = client.useMutation("recordReview");
  const resetCard = client.useMutation("resetCard");

  const [tab, setTab] = useState<"bandeiras" | "familias">("bandeiras");
  const [search, setSearch] = useState("");
  const [phaseFilter, setPhaseFilter] = useState<CardPhase | "all">("all");
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [busyCode, setBusyCode] = useState<string | null>(null);

  const cards = state?.cards ?? {};
  const now = Date.now();

  const filteredFlags = useMemo(() => {
    const q = normalizarRotulo(search);
    return FLAGS.filter((f) => {
      if (phaseFilter !== "all" && cardPhase(cards[f.c]) !== phaseFilter) return false;
      if (q) {
        const hay = [f.n, ...(f.a ?? []), f.r, f.sr, f.c].map(normalizarRotulo).join(" ");
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [search, phaseFilter, cards]);

  const selectedFlag: FlagCompact | undefined = selectedCode
    ? FLAG_BY_CODE.get(selectedCode)
    : undefined;

  async function markAsKnown(code: string) {
    setBusyCode(code);
    try {
      await recordReview({ code, outcome: "known", tzOffsetMin: new Date().getTimezoneOffset() });
    } finally {
      setBusyCode(null);
    }
  }

  async function resetSingle(code: string) {
    setBusyCode(code);
    try {
      await resetCard({ code });
    } finally {
      setBusyCode(null);
    }
  }

  const tabBtn = (active: boolean) =>
    `rounded-full px-4 py-1.5 text-sm font-medium transition ${
      active ? "bg-stone-900 text-white" : "text-stone-500 hover:text-stone-900"
    }`;
  const chip = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition ${
      active ? "border-stone-900 text-stone-900" : "border-stone-200 text-stone-500 hover:border-stone-400"
    }`;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:py-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-semibold tracking-tight text-stone-900">Atlas</h1>
        <div className="flex gap-1">
          <button type="button" onClick={() => setTab("bandeiras")} className={tabBtn(tab === "bandeiras")}>
            Todas
          </button>
          <button type="button" onClick={() => setTab("familias")} className={tabBtn(tab === "familias")}>
            Parecidas
          </button>
        </div>
      </div>

      {tab === "bandeiras" ? (
        <div className="mt-6">
          <input
            type="search"
            value={search}
            onInput={(e) => setSearch(e.currentTarget.value)}
            placeholder="Buscar país"
            className="w-full rounded-full border border-stone-300 bg-white px-5 py-2.5 text-base text-stone-900 outline-none placeholder:text-stone-400 focus:border-stone-900"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => setPhaseFilter("all")} className={chip(phaseFilter === "all")}>
              Todas
            </button>
            {PHASES.map((ph) => (
              <button
                key={ph}
                type="button"
                onClick={() => setPhaseFilter(phaseFilter === ph ? "all" : ph)}
                className={chip(phaseFilter === ph)}
              >
                <span className={`h-2 w-2 rounded-full ${PHASE_META[ph].dot}`} />
                {PHASE_META[ph].label}
              </button>
            ))}
          </div>

          <div className="mt-8 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {filteredFlags.map((flag) => (
              <button
                key={flag.c}
                type="button"
                onClick={() => setSelectedCode(flag.c)}
                className="group flex flex-col items-center rounded-xl p-2 text-center transition hover:bg-stone-50"
              >
                <span className="flex h-16 items-center">
                  <FlagImage code={flag.c} size="md" />
                </span>
                <span className="mt-3 flex items-center gap-1.5 text-sm text-stone-900">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${PHASE_META[cardPhase(cards[flag.c])].dot}`} />
                  <span>{flag.n}</span>
                </span>
              </button>
            ))}
          </div>
          {filteredFlags.length === 0 ? (
            <p className="mt-10 text-center text-stone-500">Nenhuma bandeira encontrada.</p>
          ) : null}
        </div>
      ) : null}

      {tab === "familias" ? (
        <div className="mt-8 space-y-10">
          {FAMILIES.map((fam) => (
            <section key={fam.id}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="font-semibold text-stone-900">{fam.nome}</h2>
                <Link
                  to={`/estudar/familia/${fam.id}`}
                  className="text-sm font-medium text-stone-500 hover:text-stone-900"
                >
                  Treinar
                </Link>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                {fam.membros.map((code) => {
                  const f = FLAG_BY_CODE.get(code);
                  if (!f) return null;
                  return (
                    <button
                      key={code}
                      type="button"
                      onClick={() => setSelectedCode(code)}
                      className="flex flex-col items-start rounded-xl p-2 text-left transition hover:bg-stone-50"
                    >
                      <FlagImage code={code} size="md" />
                      <span className="mt-2 text-sm font-medium text-stone-900">{f.n}</span>
                      <span className="text-xs text-stone-500">{fam.traco[code]}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      ) : null}

      {selectedFlag ? (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-stone-900/40 sm:items-center sm:p-4"
          onClick={() => setSelectedCode(null)}
        >
          <div
            role="dialog"
            aria-label={selectedFlag.n}
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-6 shadow-xl sm:rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-end">
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setSelectedCode(null)}
                className="-mr-2 -mt-2 rounded-full px-2 py-1 text-lg leading-none text-stone-400 hover:text-stone-900"
              >
                ✕
              </button>
            </div>
            <div className="flex justify-center">
              <FlagImage code={selectedFlag.c} size="lg" />
            </div>
            <h2 className="mt-6 text-center text-2xl font-semibold tracking-tight text-stone-900">
              {selectedFlag.n}
            </h2>
            {(() => {
              const card = cards[selectedFlag.c];
              const ph = cardPhase(card);
              return (
                <p className="mt-1 flex items-center justify-center gap-1.5 text-sm text-stone-500">
                  <span className={`h-2 w-2 rounded-full ${PHASE_META[ph].dot}`} />
                  {PHASE_META[ph].label}
                  {card?.t ? `, revisar ${formatIntervalPt(card.n, now)}` : ""}
                </p>
              );
            })()}

            {flagHook(selectedFlag.c) ? (
              <p className="mx-auto mt-4 max-w-sm text-center text-stone-700">{flagHook(selectedFlag.c)}</p>
            ) : null}

            {(() => {
              const fam = selectedFlag.g?.length ? FAMILY_BY_ID.get(selectedFlag.g[0]) : undefined;
              if (!fam) return null;
              const sibs = fam.membros.filter((m) => m !== selectedFlag.c);
              return (
                <div className="mt-6 border-t border-stone-100 pt-5">
                  <p className="text-center text-sm text-stone-600">{fam.traco[selectedFlag.c]}</p>
                  <div className="mt-4 flex flex-wrap justify-center gap-3">
                    {sibs.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setSelectedCode(m)}
                        className="flex flex-col items-center gap-1 rounded-lg p-1.5 hover:bg-stone-50"
                      >
                        <FlagImage code={m} size="xs" />
                        <span className="text-xs text-stone-500">{FLAG_BY_CODE.get(m)?.n}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })()}

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => navigate(`/estudar/bandeira/${selectedFlag.c}`)}
                className="rounded-full bg-stone-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-stone-700"
              >
                Praticar
              </button>
              {cardPhase(cards[selectedFlag.c]) === "nova" ||
              cardPhase(cards[selectedFlag.c]) === "aprendendo" ? (
                <button
                  type="button"
                  disabled={busyCode === selectedFlag.c}
                  onClick={() => void markAsKnown(selectedFlag.c)}
                  className="rounded-full border border-stone-300 px-5 py-2.5 text-sm font-semibold text-stone-900 hover:bg-stone-50"
                >
                  Já sei
                </button>
              ) : null}
              {cards[selectedFlag.c]?.t ? (
                <button
                  type="button"
                  disabled={busyCode === selectedFlag.c}
                  onClick={() => void resetSingle(selectedFlag.c)}
                  className="text-sm text-stone-400 hover:text-rose-700"
                >
                  Recomeçar
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
