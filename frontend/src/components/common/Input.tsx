import { useId, type ComponentPropsWithRef } from 'react'
import { CircleAlert, type LucideIcon } from 'lucide-react'

export type InputProps = ComponentPropsWithRef<'input'> & {
  label: string
  helperText?: string
  error?: string
  leadingIcon?: LucideIcon
  trailingIcon?: LucideIcon
}

export function Input({
  label,
  id,
  helperText,
  error,
  leadingIcon: LeadingIcon,
  trailingIcon: TrailingIcon,
  className,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
  ...props
}: InputProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const helpId = `${inputId}-help`
  const errorId = `${inputId}-error`
  const descriptions = [describedBy, helperText && helpId, error && errorId]
    .filter(Boolean).join(' ')

  const classes = [
    'min-h-12 w-full min-w-0 rounded-control border py-2 text-body text-ink',
    'placeholder:text-muted motion-safe:transition-colors',
    'disabled:cursor-not-allowed disabled:bg-surface-soft disabled:text-muted',
    props.readOnly ? "bg-surface-soft" : "bg-surface",
    'border-muted focus:border-brand aria-invalid:border-error',
    LeadingIcon ? 'ps-11' : 'ps-4',
    TrailingIcon ? 'pe-11' : 'pe-4',
    className,
  ].filter(Boolean).join(' ')

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <label htmlFor={inputId} className="font-semibold text-ink">
        {label}
        {props.required && <span aria-hidden="true" className="font-normal text-muted"> (required)</span>}
      </label>
      <div className="relative flex items-center">
        {LeadingIcon && (
          <LeadingIcon aria-hidden="true" className="pointer-events-none absolute start-4 size-5 text-muted" />
        )}
        <input
          {...props}
          id={inputId}
          className={classes}
          aria-describedby={descriptions || undefined}
          aria-invalid={error ? true : invalid}
        />
        {TrailingIcon && (
          <TrailingIcon aria-hidden="true" className="pointer-events-none absolute end-4 size-5 text-muted" />
        )}
      </div>
      {helperText && <p id={helpId} className="text-base text-muted">{helperText}</p>}
      {error && (
        <p id={errorId} role="alert" className="flex items-start gap-2 text-base text-error">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          {error}
        </p>
      )}
    </div>
  )
}
