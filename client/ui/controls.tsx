import type { JSX, Ref } from "preact";
import { CloseIcon } from "./icons";
import { cn, fieldSurface, focusRing, mutedText } from "./tokens";

const buttonVariants = {
  primary: "rounded-full bg-stone-900 font-semibold text-white transition-colors hover:bg-stone-700 disabled:opacity-30",
  outline: "rounded-full border border-stone-300 font-semibold text-stone-900 transition-colors hover:bg-stone-50 disabled:opacity-50",
  quiet: mutedText,
  danger: "font-medium text-rose-800 hover:underline disabled:opacity-50 disabled:no-underline",
  pill: "rounded-full font-medium transition-colors",
  chip: "inline-flex items-center gap-1.5 rounded-full border border-stone-200 px-3 py-1 text-sm text-stone-500 transition-colors hover:border-stone-400 aria-pressed:border-stone-900 aria-pressed:text-stone-900",
  tile: "rounded-xl p-2 transition-colors hover:bg-stone-50",
  plain: ""
};

const buttonSizes = {
  compact: "px-3.5 py-1.5 text-sm",
  small: "px-5 py-2.5 text-sm",
  regular: "px-6 py-3 text-sm",
  large: "px-7 py-3.5 text-base"
};

type ButtonVariant = keyof typeof buttonVariants;
type ButtonSize = keyof typeof buttonSizes;

export function buttonClass(variant: ButtonVariant, size?: ButtonSize) {
  return cn(focusRing, buttonVariants[variant], size && buttonSizes[size]);
}

type ButtonProps = Omit<JSX.IntrinsicElements["button"], "className"> & {
  className?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
};

export function Button({ variant = "primary", size, type = "button", className, ...props }: ButtonProps) {
  const defaultSize = variant === "primary" || variant === "outline" ? "regular" : undefined;
  return <button {...props} type={type} className={cn(buttonClass(variant, size ?? defaultSize), className)} />;
}

export function CloseButton({ className, ...props }: Omit<ButtonProps, "variant" | "size" | "children">) {
  return (
    <Button
      {...props}
      variant="plain"
      className={cn("rounded-full px-2 py-1 text-lg leading-none text-stone-400 hover:text-stone-900", className)}
    >
      <CloseIcon />
    </Button>
  );
}

const inputVariants = {
  standard: cn(fieldSurface, "rounded-lg px-3 py-2"),
  search: cn(fieldSurface, "rounded-full px-5 py-2.5"),
  answer: cn(fieldSurface, "min-w-0 flex-1 rounded-full px-5 py-3"),
  correct: "min-w-0 flex-1 rounded-full border border-emerald-600 bg-emerald-50 px-5 py-3 font-medium text-emerald-900"
};

type InputProps = Omit<JSX.IntrinsicElements["input"], "ref" | "className"> & {
  className?: string;
  variant?: keyof typeof inputVariants;
  inputRef?: Ref<HTMLInputElement>;
};

export function Input({ variant = "standard", inputRef, className, ...props }: InputProps) {
  return (
    <input
      {...props}
      ref={inputRef}
      className={cn("text-base outline-none placeholder:text-stone-400 focus:border-stone-900", inputVariants[variant], className)}
    />
  );
}
