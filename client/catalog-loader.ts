import { hydrateCatalog, isCatalogReady, type RawCatalogData } from "../shared/catalog";

const CACHE_KEY = "bandeiras:catalog:v2";
const BASES = [
  "https://cdn.jsdelivr.net/gh/bdcdo/bandeiras-app@main/data",
  "https://raw.githubusercontent.com/bdcdo/bandeiras-app/main/data"
];

interface CachedCatalog {
  data: RawCatalogData;
  hooks: Record<string, string>;
}

/** Hidrata de forma síncrona se já houver cópia em localStorage (sem atraso nas visitas seguintes). */
export function hydrateFromCache(): boolean {
  if (isCatalogReady()) return true;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as CachedCatalog;
    if (!Array.isArray(parsed?.data?.flags) || !parsed.hooks) return false;
    hydrateCatalog(parsed.data, parsed.hooks);
    return true;
  } catch {
    return false;
  }
}

let pending: Promise<void> | undefined;

export function ensureCatalog(): Promise<void> {
  if (hydrateFromCache()) return Promise.resolve();
  if (pending) return pending;
  pending = (async () => {
    let lastError: unknown;
    for (const base of BASES) {
      try {
        const [catRes, hooksRes] = await Promise.all([
          fetch(`${base}/catalog.json`),
          fetch(`${base}/hooks.json`)
        ]);
        if (!catRes.ok || !hooksRes.ok) throw new Error(`HTTP ${catRes.status}/${hooksRes.status}`);
        const [data, hooks] = (await Promise.all([catRes.json(), hooksRes.json()])) as [
          RawCatalogData,
          Record<string, string>
        ];
        hydrateCatalog(data, hooks);
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify({ data, hooks }));
        } catch {}
        return;
      } catch (err) {
        lastError = err;
      }
    }
    pending = undefined;
    throw lastError ?? new Error("Não foi possível carregar o catálogo.");
  })();
  return pending;
}
