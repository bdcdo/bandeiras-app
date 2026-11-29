import { Link, useAuth } from "lakebed/client";
import { useState } from "preact/hooks";
import { DEFAULT_SETTINGS, type UserSettings } from "../../shared/srs";
import { client } from "../api";
import { useAppState } from "../cache";
import { clearOutbox } from "../outbox";
import { Button, buttonClass, Input } from "../ui/controls";
import { Heading, Skeleton } from "../ui/feedback";
import { fieldSurface, focusRing, cn } from "../ui/tokens";

export function SettingsView() {
  const { userId } = useAuth();
  const state = useAppState();
  const updateSettings = client.useMutation("updateSettings");
  const resetAllProgress = client.useMutation("resetAllProgress");
  const [revealReset, setRevealReset] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [resetError, setResetError] = useState("");
  const [resetting, setResetting] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const [saving, setSaving] = useState(false);
  const [settingsError, setSettingsError] = useState("");

  if (state === undefined) {
    return (
      <div className="mx-auto max-w-md px-4 py-10">
        <Skeleton className="h-40 rounded-2xl" />
      </div>
    );
  }

  const settings = state.settings ?? DEFAULT_SETTINGS;
  const goals = [...new Set([8, 12, 20, 30, settings.dailyGoal])].sort((a, b) => a - b);
  const confirmed = confirmText.trim().toUpperCase() === "ZERAR";

  async function save(changes: Partial<Pick<UserSettings, "dailyGoal" | "preferTyping">>) {
    if (saving) return;
    setSaving(true);
    setSettingsError("");
    try {
      await updateSettings(changes);
    } catch {
      setSettingsError("Não foi possível salvar o ajuste. Tente novamente.");
    } finally {
      setSaving(false);
    }
  }

  function closeReset() {
    setConfirmText("");
    setResetError("");
    setRevealReset(false);
  }

  async function erase(e: Event) {
    e.preventDefault();
    if (!confirmed || resetting || !userId) return;
    setResetting(true);
    setResetError("");
    try {
      const { resetAt } = await resetAllProgress();
      clearOutbox(userId, resetAt);
      closeReset();
      setResetDone(true);
    } catch {
      setResetError("Não foi possível apagar o progresso. Tente novamente.");
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="mx-auto max-w-md px-4 py-10">
      <Heading size="compact">Ajustes</Heading>

      <div className="mt-8 flex flex-col gap-4 text-sm">
        <label className="flex items-center justify-between gap-4">
          <span className="text-stone-700">Meta diária</span>
          <select
            className={cn(fieldSurface, focusRing, "rounded-lg px-2.5 py-1.5")}
            value={settings.dailyGoal}
            disabled={saving}
            onChange={(e) => void save({ dailyGoal: Number(e.currentTarget.value) })}
          >
            {goals.map((n) => (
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
            className="size-4 accent-stone-900"
            type="checkbox"
            disabled={saving}
            onChange={(e) => void save({ preferTyping: e.currentTarget.checked })}
          />
        </label>
        {settingsError ? <p role="alert" className="text-rose-800">{settingsError}</p> : null}
      </div>

      <div className="mt-24">
        {revealReset ? (
          <form onSubmit={(e) => void erase(e)}>
            <p className="text-sm text-stone-500">
              Apaga as bandeiras estudadas, a sequência e os erros. Não dá para desfazer.
            </p>
            <label className="mt-4 block text-sm text-stone-700">
              Digite ZERAR para confirmar
              <Input
                value={confirmText}
                autoComplete="off"
                autoCapitalize="characters"
                spellcheck={false}
                disabled={resetting}
                className="mt-2 w-full"
                onInput={(e) => setConfirmText(e.currentTarget.value)}
              />
            </label>
            <div className="mt-4 flex flex-wrap gap-4 text-sm">
              <Button variant="quiet" disabled={resetting} onClick={closeReset} className="py-3">
                Cancelar
              </Button>
              <Button type="submit" variant="danger" disabled={!confirmed || resetting} className="py-3">
                {resetting ? "Apagando…" : "Apagar tudo"}
              </Button>
            </div>
            {resetError ? (
              <p role="alert" className="mt-3 text-sm text-rose-800">
                {resetError}
              </p>
            ) : null}
          </form>
        ) : (
          <Button
            variant="quiet"
            onClick={() => {
              setResetDone(false);
              setRevealReset(true);
            }}
            className="py-3 text-sm"
          >
            Apagar progresso
          </Button>
        )}
        {resetDone ? <p role="status" className="mt-2 text-sm text-stone-700">Progresso apagado.</p> : null}
      </div>

      <Link to="/" className={cn(buttonClass("quiet"), "mt-10 inline-block text-sm")}>
        Início
      </Link>
    </div>
  );
}
