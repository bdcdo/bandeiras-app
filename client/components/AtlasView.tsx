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
  applyStudyAnswer,
  cardPhase,
  cardToTuple,
  formatIntervalPt,
  normalizarRotulo,
  type CardPhase
} from "../../shared/srs";
import { flagHook } from "../../shared/hooks";
import { useAppState } from "../cache";
import { enqueueAnswer, flushOutbox } from "../outbox";
import { FlagImage } from "./FlagImage";
import { Dialog } from "../ui/Dialog";
import { Button, buttonClass, CloseButton, Input } from "../ui/controls";
import { Heading } from "../ui/feedback";
import { cn, mutedText, selectionClass } from "../ui/tokens";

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
      const at = Date.now();
      const next = applyStudyAnswer(cards, code, "known", at);
      enqueueAnswer({ code, outcome: "known", at, card: next[code] ? cardToTuple(next[code]) : undefined });
      await flushOutbox();
    } finally {
      setBusyCode(null);
    }
  }

  async function resetSingle(code: string) {
    setBusyCode(code);
    try {
      enqueueAnswer({ code, outcome: "reset", card: null });
      await flushOutbox();
    } finally {
      setBusyCode(null);
    }
  }

  const tabBtn = (active: boolean) => cn(buttonClass("pill"), "px-4 py-1.5 text-sm", selectionClass(active));

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:py-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Heading>Atlas</Heading>
        <div className="flex gap-1">
          <Button variant="plain" aria-pressed={tab === "bandeiras"} onClick={() => setTab("bandeiras")} className={tabBtn(tab === "bandeiras")}>
            Todas
          </Button>
          <Button variant="plain" aria-pressed={tab === "familias"} onClick={() => setTab("familias")} className={tabBtn(tab === "familias")}>
            Parecidas
          </Button>
        </div>
      </div>

      {tab === "bandeiras" ? (
        <div className="mt-6">
          <Input
            type="search"
            variant="search"
            aria-label="Buscar país"
            value={search}
            onInput={(e) => setSearch(e.currentTarget.value)}
            placeholder="Buscar país"
            className="w-full"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="chip" aria-pressed={phaseFilter === "all"} onClick={() => setPhaseFilter("all")}>
              Todas
            </Button>
            {PHASES.map((ph) => (
              <Button
                key={ph}
                variant="chip"
                aria-pressed={phaseFilter === ph}
                onClick={() => setPhaseFilter(phaseFilter === ph ? "all" : ph)}
              >
                <span className={`size-2 rounded-full ${PHASE_META[ph].dot}`} />
                {PHASE_META[ph].label}
              </Button>
            ))}
          </div>

          <div className="mt-8 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {filteredFlags.map((flag) => (
              <Button
                key={flag.c}
                variant="tile"
                onClick={() => setSelectedCode(flag.c)}
                className="group flex flex-col items-center text-center"
              >
                <span className="flex h-16 items-center">
                  <FlagImage code={flag.c} size="md" />
                </span>
                <span className="mt-3 flex items-center gap-1.5 text-sm text-stone-900">
                  <span className={`size-1.5 shrink-0 rounded-full ${PHASE_META[cardPhase(cards[flag.c])].dot}`} />
                  <span>{flag.n}</span>
                </span>
              </Button>
            ))}
          </div>
          {filteredFlags.length === 0 ? (
            <p className="mt-10 text-center text-stone-500">Nenhuma bandeira encontrada.</p>
          ) : null}
        </div>
      ) : null}

      {tab === "familias" ? (
        <div className="mt-8 flex flex-col gap-10">
          {FAMILIES.map((fam) => (
            <section key={fam.id}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="font-semibold text-stone-900">{fam.nome}</h2>
                <Link to={`/estudar/familia/${fam.id}`} className={cn(mutedText, "text-sm font-medium")}>
                  Treinar
                </Link>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                {fam.membros.map((code) => {
                  const f = FLAG_BY_CODE.get(code);
                  if (!f) return null;
                  return (
                    <Button
                      key={code}
                      variant="tile"
                      onClick={() => setSelectedCode(code)}
                      className="flex flex-col items-start text-left"
                    >
                      <FlagImage code={code} size="md" />
                      <span className="mt-2 text-sm font-medium text-stone-900">{f.n}</span>
                      <span className="text-xs text-stone-500">{fam.traco[code]}</span>
                    </Button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      ) : null}

      {selectedFlag ? (
        <Dialog label={selectedFlag.n} onDismiss={() => setSelectedCode(null)}>
            <div className="flex justify-end">
              <CloseButton aria-label="Fechar" onClick={() => setSelectedCode(null)} className="-mr-2 -mt-2" />
            </div>
            <div className="flex justify-center">
              <FlagImage code={selectedFlag.c} size="lg" />
            </div>
            <Heading as="h2" size="compact" className="mt-6 text-center">
              {selectedFlag.n}
            </Heading>
            {(() => {
              const card = cards[selectedFlag.c];
              const ph = cardPhase(card);
              return (
                <p className="mt-1 flex items-center justify-center gap-1.5 text-sm text-stone-500">
                  <span className={`size-2 rounded-full ${PHASE_META[ph].dot}`} />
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
                      <Button
                        key={m}
                        variant="tile"
                        onClick={() => setSelectedCode(m)}
                        className="flex flex-col items-center gap-1 rounded-lg p-1.5"
                      >
                        <FlagImage code={m} size="xs" />
                        <span className="text-xs text-stone-500">{FLAG_BY_CODE.get(m)?.n}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              );
            })()}

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Button size="small" onClick={() => navigate(`/estudar/bandeira/${selectedFlag.c}`)}>
                Praticar
              </Button>
              {cardPhase(cards[selectedFlag.c]) === "nova" ||
              cardPhase(cards[selectedFlag.c]) === "aprendendo" ? (
                <Button
                  variant="outline"
                  size="small"
                  disabled={busyCode === selectedFlag.c}
                  onClick={() => void markAsKnown(selectedFlag.c)}
                >
                  Já sei
                </Button>
              ) : null}
              {cards[selectedFlag.c]?.t ? (
                <Button
                  variant="plain"
                  disabled={busyCode === selectedFlag.c}
                  onClick={() => void resetSingle(selectedFlag.c)}
                  className="text-sm text-stone-400 hover:text-rose-700"
                >
                  Recomeçar
                </Button>
              ) : null}
            </div>
        </Dialog>
      ) : null}
    </div>
  );
}
