import { CATALOG_EXTRAS, FLAG_HOOKS } from "./catalog";

export { FLAG_HOOKS };

export function flagHook(code: string): string | undefined {
  return FLAG_HOOKS[code];
}

export function flagComparison(target: string, other: string): readonly [string, string] | undefined {
  if ((target === "uz" && other === "kg") || (target === "kg" && other === "uz")) {
    return [FLAG_HOOKS[target], FLAG_HOOKS[other]];
  }
  const forward = CATALOG_EXTRAS.comparisons[`${target}:${other}`];
  if (forward) return forward;
  const reverse = CATALOG_EXTRAS.comparisons[`${other}:${target}`];
  if (reverse) return [reverse[1], reverse[0]];
}
