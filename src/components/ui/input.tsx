import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { FieldError } from "./field-error";

/*
 * Shared looks for form fields, so every box in the app lines up the same way.
 * `cn` only joins class names, so a later class doesn't replace an earlier one of the same kind
 * (which one wins depends on the order of Tailwind's CSS: "h-10 h-9" stays 40px tall). So the
 * size, width and text size are chosen through options here, never by adding classes after these.
 */
const fieldLook =
  "rounded-control border bg-surface-raised text-foreground placeholder:text-subtle transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-60";

/** One-line text box without a border colour (the Input components add the normal or error colour). */
const inputShape = `${fieldLook} h-10 w-full px-3.5 text-sm`;

/** For a one-line <input> written by hand (prefer the Input component, which adds a label). */
export const inputClasses = `${inputShape} border-border`;

/** For a <textarea>: room for its `rows`, padding above and below the text, and it can be made taller. */
export const textareaClasses = `${fieldLook} border-border block w-full min-h-20 resize-y px-3.5 py-2.5 text-sm leading-relaxed`;

const SELECT_SIZES = { md: "h-10 px-3 text-sm", sm: "h-9 px-2.5 text-xs", xs: "h-8 px-2 text-xs" } as const;

/** For a native <select>, matching the inputs. `width` is a Tailwind width class ("w-full" unless given). */
export function selectClassesFor({ size = "md", width = "w-full" }: { size?: keyof typeof SELECT_SIZES; width?: string } = {}) {
  return `${fieldLook} border-border ${SELECT_SIZES[size]} ${width}`;
}

/** For a native <select> as wide as its box. */
export const selectClasses = selectClassesFor();

/** The label above a field (the same for every kind of field). */
export const fieldLabelClasses = "block text-xs font-semibold text-muted";

type InputProps = Omit<ComponentProps<"input">, "id"> & {
  id: string;
  label: string;
  error?: string;
  hint?: ReactNode;
  /** Extra content on the right of the label row, e.g. a "Forgot password?" link. */
  labelAction?: ReactNode;
};

/** Text input with a label, optional hint and error message, all wired up for screen readers. */
export function Input({
  id,
  label,
  error,
  hint,
  labelAction,
  required,
  className,
  ...props
}: InputProps) {
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [hint ? hintId : null, error ? errorId : null]
    .filter(Boolean)
    .join(" ");

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <label htmlFor={id} className={fieldLabelClasses}>
          {label}
          {required && (
            <span aria-hidden="true" className="text-danger">
              {" "}
              *
            </span>
          )}
        </label>
        {labelAction}
      </div>
      <input
        id={id}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={cn(inputShape, error ? "border-danger" : "border-border", className)}
        {...props}
      />
      {hint && (
        <div id={hintId} className="mt-1.5 text-xs text-subtle">
          {hint}
        </div>
      )}
      <FieldError id={errorId} message={error} />
    </div>
  );
}

type TextareaProps = Omit<ComponentProps<"textarea">, "id"> & {
  id: string;
  label: string;
  error?: string;
  hint?: ReactNode;
};

/** Multi-line text box with a label, like Input. */
export function Textarea({ id, label, error, hint, required, className, rows = 3, ...props }: TextareaProps) {
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ");
  return (
    <div>
      <label htmlFor={id} className={cn(fieldLabelClasses, "mb-1.5")}>
        {label}
        {required && (
          <span aria-hidden="true" className="text-danger">
            {" "}
            *
          </span>
        )}
      </label>
      <textarea
        id={id}
        rows={rows}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={cn(textareaClasses, error && "border-danger!", className)}
        {...props}
      />
      {hint && (
        <div id={hintId} className="mt-1.5 text-xs text-subtle">
          {hint}
        </div>
      )}
      <FieldError id={errorId} message={error} />
    </div>
  );
}
