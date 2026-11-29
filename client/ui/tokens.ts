export const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900";
export const fieldSurface = "border border-stone-300 bg-white text-stone-900";
export const mutedText = "text-stone-500 hover:text-stone-900";
export const selectionClass = (active: boolean) =>
  active ? "bg-stone-900 text-white" : mutedText;

export function cn(...classes: (string | false | null | undefined)[]) {
  return classes.filter(Boolean).join(" ");
}
