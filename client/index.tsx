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
import { useEffect } from "preact/hooks";
import { bindOutbox, flushOutbox, usePendingAnswers } from "./outbox";
import { AccountAction } from "./components/AccountAction";
import { AtlasView } from "./components/AtlasView";
import { Dashboard } from "./components/Dashboard";
import { StudySession } from "./components/StudySession";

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
        className="h-7 w-7 shrink-0 rounded-full border border-stone-300 bg-stone-100 object-cover"
        referrerPolicy="no-referrer"
        src={picture}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-stone-300 bg-[#16355E] text-xs font-bold text-white"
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
      <button type="button" className="underline" onClick={() => void flushOutbox()}>Tentar agora</button>
    </p>
  ) : null;
}

function SessionGate({ children }: { children: ComponentChildren }) {
  const auth = useAuth();
  if (auth.isLoading) {
    return null;
  }
  if (canAccessApp()) {
    return (
      <>
        <OutboxBinder />
        {children}
      </>
    );
  }
  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <section className="p-8 text-center">
        {auth.error ? (
          <p role="alert" className="text-sm text-rose-700">
            {auth.error}
          </p>
        ) : (
          <p className="text-stone-600">Entre para salvar seu progresso.</p>
        )}
        <div className="mt-5 flex flex-wrap justify-center gap-3">
          {auth.error ? (
            <button
              className="rounded-xl border border-stone-300 px-4 py-2 text-sm font-medium text-stone-900 hover:bg-stone-50"
              type="button"
              onClick={() => void retryAuth()}
            >
              Tentar novamente
            </button>
          ) : null}
          <SignInWithGoogle className="rounded-full bg-stone-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-stone-700" />
        </div>
      </section>
    </main>
  );
}

function Header() {
  const auth = useAuth();
  const location = useLocation();
  const path = location.pathname;

  const navLinkClass = (active: boolean) =>
    `rounded-full px-3.5 py-1.5 text-sm font-medium transition ${
      active ? "bg-stone-900 text-white" : "text-stone-500 hover:text-stone-900"
    }`;

  return (
    <header className="sticky top-0 z-30 border-b border-stone-100 bg-white/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-4 sm:gap-6">
          <Link to="/" className="flex items-center gap-2.5 text-stone-950">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-stone-900">
              <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none">
                <path d="M5 4V20" stroke="#F8F7F2" strokeWidth="2.2" strokeLinecap="round" />
                <path d="M6.5 5.5C10.5 3.8 14.5 7.2 19 5.5V14C14.5 15.7 10.5 12.3 6.5 14V5.5Z" fill="#E6B641" />
                <path d="M6.5 9.8C10.5 8.1 14.5 11.5 19 9.8V14C14.5 15.7 10.5 12.3 6.5 14V9.8Z" fill="#2A8C64" />
              </svg>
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

        <div className="flex items-center gap-2.5">
          {auth.isLoading ? null : auth.isSignedIn ? (
            <div className="flex items-center gap-2.5">
              <div className="flex items-center gap-2">
                <AuthAvatar label={auth.displayName} picture={auth.picture} />
              </div>
              <AccountAction leaving className="rounded-full px-3 py-1.5 text-sm text-stone-500 transition hover:text-stone-900" />
            </div>
          ) : (
            <AccountAction className="rounded-full border border-stone-300 px-3.5 py-1.5 text-sm font-medium text-stone-900 transition hover:bg-stone-50" />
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
          <main className="pb-12">
            <Routes>
              <Route path="/" element={<Dashboard />} />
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
