import type { JSX } from "preact";
import { cn } from "./tokens";

const headingSizes = {
  compact: "text-2xl",
  standard: "text-3xl",
  hero: "text-3xl sm:text-4xl"
};

type HeadingProps = Omit<JSX.IntrinsicElements["h1"], "className"> & {
  className?: string;
  as?: "h1" | "h2";
  size?: keyof typeof headingSizes;
};

export function Heading({ as: Tag = "h1", size = "standard", className, ...props }: HeadingProps) {
  return <Tag {...props} className={cn("font-semibold tracking-tight text-stone-900", headingSizes[size], className)} />;
}

export function Skeleton({ className }: { className: string }) {
  return <div aria-hidden="true" className={cn("rounded-xl bg-stone-100 motion-safe:animate-pulse", className)} />;
}

export function ProgressBar({ label, percent, className }: { label: string; percent: number; className?: string }) {
  const fill = Math.min(100, Math.max(0, percent));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(fill)}
      className={cn("h-1.5 overflow-hidden rounded-full bg-stone-100", className)}
    >
      <div className="h-full rounded-full bg-stone-900 motion-safe:transition-[width] motion-safe:duration-300" style={{ width: `${fill}%` }} />
    </div>
  );
}
