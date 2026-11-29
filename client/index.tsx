import {
  canAccessApp,
  Link,
  retryAuth,
  Route,
  Router,
  Routes,
  SignInWithGoogle,
  useAuth,
  useLocation
} from "lakebed/client";
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { ensureCatalog, hydrateFromCache } from "./catalog-loader";
import { bindOutbox, flushOutbox, usePendingAnswers } from "./outbox";
import { AccountAction } from "./components/AccountAction";
import { AtlasView } from "./components/AtlasView";
import { Dashboard } from "./components/Dashboard";
import { SettingsView } from "./components/SettingsView";
import { StudySession } from "./components/StudySession";
import { Button, buttonClass } from "./ui/controls";
import { FlagMark, GearIcon } from "./ui/icons";
import { cn, selectionClass } from "./ui/tokens";

// Abre a conexão com o servidor das bandeiras já no carregamento, antes da primeira imagem
if (typeof document !== "undefined" && !document.querySelector('link[href="https://flagcdn.com"]')) {
  const link = document.createElement("link");
  link.rel = "preconnect";
  link.href = "https://flagcdn.com";
  document.head.appendChild(link);
}

function AuthAvatar({ label, picture }: { label: string; picture?: string }) {
  const initial = label.trim().slice(0, 1).toUpperCase() || "?";

  if (picture) {
    return (
      <img
        alt=""
        className="size-7 shrink-0 rounded-full border border-stone-300 bg-stone-100 object-cover"
        referrerPolicy="no-referrer"
        src={picture}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className="flex size-7 shrink-0 items-center justify-center rounded-full border border-stone-300 bg-[#16355E] text-xs font-bold text-white"
    >
      {initial}
    </span>
  );
}

/** Liga a fila de respostas à pessoa logada e envia o que ficou pendente da última visita. */
function OutboxBinder() {
  const auth = useAuth();
  const user = auth.userId ?? null;
  const { atRisk } = usePendingAnswers(user);
  useEffect(() => {
    bindOutbox(user, auth.isSignedIn);
  }, [user, auth.isSignedIn]);
  return atRisk ? (
    <p role="alert" className="mx-auto max-w-xl px-4 py-2 text-sm text-rose-800">
      O navegador não conseguiu guardar as respostas. Mantenha esta aba aberta até sincronizar.{" "}
      <Button variant="plain" className="underline" onClick={() => void flushOutbox()}>Tentar agora</Button>
    </p>
  ) : null;
}

function formatAuthError(error: string): { text: string; isStaleCallback: boolean } {
  if (/verifier|state mismatch|callback route mismatch/i.test(error)) {
    return {
      text: "O login com o Google foi interrompido antes de concluir. Clique abaixo para entrar novamente.",
      isStaleCallback: true
    };
  }
  return { text: error, isStaleCallback: false };
}

function SessionGate({ children }: { children: ComponentChildren }) {
  const auth = useAuth();
  const [catalogReady, setCatalogReady] = useState(() => hydrateFromCache());
  const [catalogError, setCatalogError] = useState(false);

  function load() {
    setCatalogError(false);
    void ensureCatalog()
      .then(() => setCatalogReady(true))
      .catch(() => setCatalogError(true));
  }

  useEffect(() => {
    if (!catalogReady) load();
  }, [catalogReady]);

  if (auth.isLoading) {
    return null;
  }
  if (canAccessApp()) {
    if (catalogError) {
      return (
        <main className="mx-auto max-w-md px-4 py-16 text-center">
          <p role="alert" className="text-sm text-rose-700">Não foi possível carregar o catálogo de bandeiras.</p>
          <Button variant="outline" size="small" className="mt-4" onClick={load}>Tentar novamente</Button>
        </main>
      );
    }
    if (!catalogReady) return null;
    return (
      <>
        <OutboxBinder />
        {children}
      </>
    );
  }
  const err = auth.error ? formatAuthError(auth.error) : null;
  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <section className="p-8 text-center">
        {err ? (
          <p role="alert" className="text-sm text-rose-700">
            {err.text}
          </p>
        ) : (
          <p className="text-stone-600">Entre para salvar seu progresso.</p>
        )}
        <div className="mt-5 flex flex-wrap justify-center gap-3">
          {err ? (
            <Button variant="outline" size="small" onClick={() => void retryAuth()}>
              {err.isStaleCallback ? "Continuar como visitante" : "Tentar novamente"}
            </Button>
          ) : null}
          <SignInWithGoogle className={buttonClass("primary", "small")}>Entrar com Google</SignInWithGoogle>
        </div>
      </section>
    </main>
  );
}

function Header() {
  const auth = useAuth();
  const location = useLocation();
  const path = location.pathname;

  const navLinkClass = (active: boolean) => cn(buttonClass("pill", "compact"), selectionClass(active));

  const gearLink = (
    <Link
      to="/ajustes"
      aria-label="Ajustes"
      title="Ajustes"
      className={cn(
        "flex size-8 items-center justify-center rounded-full transition-colors",
        path === "/ajustes"
          ? "bg-stone-900 text-white"
          : "text-stone-500 hover:bg-stone-100 hover:text-stone-900"
      )}
    >
      <GearIcon />
    </Link>
  );

  return (
    <header className="sticky top-0 z-30 border-b border-stone-100 bg-white/95">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-4 sm:gap-6">
          <Link to="/" className="flex items-center gap-2.5 text-stone-950">
            <span className="flex size-8 items-center justify-center rounded-lg bg-stone-900">
              <FlagMark />
            </span>
            <span className="hidden text-sm font-semibold tracking-tight sm:inline">Bandeiras</span>
          </Link>

          <nav className="flex items-center gap-1">
            <Link to="/" className={navLinkClass(path === "/")}>
              Início
            </Link>
            <Link to="/atlas" className={navLinkClass(path === "/atlas")}>
              Atlas
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {auth.isLoading ? null : auth.isSignedIn ? (
            <>
              <AuthAvatar label={auth.displayName} picture={auth.picture} />
              {gearLink}
              <AccountAction leaving className={cn(buttonClass("quiet"), "rounded-full px-3 py-1.5 text-sm")} />
            </>
          ) : (
            <>
              {gearLink}
              <AccountAction className={buttonClass("outline", "compact")} />
            </>
          )}
        </div>
      </div>
    </header>
  );
}

export function App() {
  return (
    <Router>
      <div className="min-h-screen bg-white text-stone-900 antialiased">
        <Header />
        <SessionGate>
          <main className="pb-6">
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/ajustes" element={<SettingsView />} />
              <Route path="/estudar" element={<StudySession forcedMode="daily" />} />
              <Route path="/estudar/:mode" element={<StudySession />} />
              <Route path="/estudar/familia/:familyId" element={<StudySession forcedMode="family" />} />
              <Route path="/estudar/bandeira/:code" element={<StudySession forcedMode="single" />} />
              <Route path="/atlas" element={<AtlasView />} />
              <Route path="*" element={<Dashboard />} />
            </Routes>
          </main>
        </SessionGate>
      </div>
    </Router>
  );
}
