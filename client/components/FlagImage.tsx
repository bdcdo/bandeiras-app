import { useEffect, useState } from "preact/hooks";
import { FLAG_BY_CODE, flagFallbackUrl, flagImageUrl, type FlagWidth } from "../../shared/catalog";

type FlagSize = "xs" | "sm" | "md" | "lg" | "xl" | "prompt";

/** Largura do arquivo para cada tamanho na tela, já contando telas de alta densidade (2x). */
const WIDTH_FOR_SIZE: Record<FlagSize, FlagWidth> = {
  xs: 80,
  sm: 160,
  md: 320,
  lg: 640,
  prompt: 640,
  xl: 640
};

const preloaded = new Set<string>();

/** Baixa e decodifica as bandeiras antes de aparecerem, para a próxima pergunta vir pronta. */
export function preloadFlags(codes: Iterable<string>, size: FlagSize = "xl") {
  for (const code of codes) {
    const src = flagImageUrl(code, WIDTH_FOR_SIZE[size]);
    if (preloaded.has(src)) continue;
    preloaded.add(src);
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    img.decode?.().catch(() => {});
  }
}

interface FlagImageProps {
  code: string;
  alt?: string;
  size?: FlagSize;
  className?: string;
}

const HEIGHT_CLASS: Record<NonNullable<FlagImageProps["size"]>, string> = {
  xs: "h-6",
  sm: "h-9",
  md: "h-16",
  lg: "h-32 sm:h-40",
  prompt: "h-24 sm:h-52",
  xl: "h-40 sm:h-52"
};

/**
 * Renderiza a bandeira respeitando a proporção real (importante para Suíça, Nepal,
 * Catar, Mônaco vs Indonésia), com borda neutra sutil para destacar campos brancos.
 */
export function FlagImage({ code, alt, size = "md", className = "" }: FlagImageProps) {
  const [useFallback, setUseFallback] = useState(false);

  useEffect(() => {
    setUseFallback(false);
  }, [code]);

  const flag = FLAG_BY_CODE.get(code);
  const src = useFallback ? flagFallbackUrl(code) : flagImageUrl(code, WIDTH_FOR_SIZE[size]);
  const isNepal = code === "np";

  // Altura e largura limitadas ao mesmo tempo: bandeira larga (Catar) encolhe inteira em vez de deformar
  return (
    <span
      className={`inline-flex min-w-0 max-w-full items-center justify-center ${HEIGHT_CLASS[size]} ${className}`}
    >
      <img
        alt={alt ?? (flag ? `Bandeira de ${flag.n}` : `Bandeira ${code}`)}
        className={`block h-auto max-h-full w-auto max-w-full ${
          isNepal
            ? "drop-shadow-sm"
            : "rounded-[4px] border border-stone-900/12 bg-white shadow-xs"
        }`}
        decoding="async"
        loading={size === "lg" || size === "xl" || size === "prompt" ? "eager" : "lazy"}
        src={src}
        onError={() => {
          if (!useFallback) setUseFallback(true);
        }}
      />
    </span>
  );
}
