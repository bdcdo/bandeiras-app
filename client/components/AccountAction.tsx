import { signInWithGoogle, signOut } from "lakebed/client";
import { useState } from "preact/hooks";
import { flushOutbox } from "../outbox";
import { Button } from "../ui/controls";

export function AccountAction({ className, leaving = false }: { className: string; leaving?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function changeAccount() {
    setBusy(true);
    setMessage("");
    let redirecting = false;
    try {
      if (!(await flushOutbox())) {
        setMessage("Ainda há respostas para sincronizar. Volte à rede e tente novamente.");
        return;
      }
      if (leaving) {
        await signOut();
      } else {
        redirecting = true;
        await signInWithGoogle();
      }
    } catch {
      redirecting = false;
      setMessage("Falha ao conectar. Tente novamente.");
    } finally {
      if (!redirecting) setBusy(false);
    }
  }

  return (
    <div className="relative">
      <Button variant="plain" className={className} disabled={busy} onClick={() => void changeAccount()}>
        {leaving ? (busy ? "Saindo…" : "Sair") : "Entrar com Google"}
      </Button>
      {message ? (
        <p role="alert" className="absolute right-0 z-40 mt-2 w-52 rounded-lg border border-stone-200 bg-white p-3 text-sm text-rose-800">
          {message}
        </p>
      ) : null}
    </div>
  );
}
