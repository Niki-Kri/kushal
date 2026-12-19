import type { ComponentPropsWithRef } from 'react'
import { LoaderCircle, type LucideIcon } from 'lucide-react'

const variants = {
  primary: 'bg-brand text-surface shadow-card enabled:hover:bg-ink',
  secondary: 'bg-surface-soft text-brand enabled:hover:bg-sage/40',
  outline: 'border-brand text-brand enabled:hover:bg-surface-soft',
  ghost: 'text-brand enabled:hover:bg-surface-soft',
  destructive: 'bg-error text-surface shadow-card enabled:hover:underline',
}

const sizes = {
  sm: 'min-h-11 px-3 py-2 text-base',
  md: 'min-h-12 px-4 py-2 text-body sm:px-5',
  lg: 'min-h-14 px-5 py-3 text-lg sm:px-7',
}

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  children: string
  variant?: keyof typeof variants
  size?: keyof typeof sizes
  leadingIcon?: LucideIcon
  trailingIcon?: LucideIcon
  loading?: boolean
  loadingLabel?: string
}

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  leadingIcon: LeadingIcon,
  trailingIcon: TrailingIcon,
  loading = false,
  loadingLabel,
  type = 'button',
  disabled,
  className,
  ...props
}: ButtonProps) {
  const classes = [
    'inline-flex max-w-full items-center justify-center gap-2 rounded-control border font-semibold',
    'motion-safe:transition-colors disabled:opacity-70',
    variant !== 'outline' && 'border-transparent',
    loading ? 'cursor-wait' : 'disabled:cursor-not-allowed',
    variants[variant],
    sizes[size],
    className,
  ].filter(Boolean).join(' ')

  return (
    <button
      {...props}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || props['aria-busy']}
      className={classes}
    >
      {loading ? (
        <LoaderCircle aria-hidden="true" className="size-5 shrink-0 motion-safe:animate-spin" />
      ) : LeadingIcon && (
        <LeadingIcon aria-hidden="true" className="size-5 shrink-0" />
      )}
      <span className="min-w-0 wrap-anywhere">
        {loading ? (loadingLabel ?? `${children} — Loading…`) : children}
      </span>
      {!loading && TrailingIcon && (
        <TrailingIcon aria-hidden="true" className="size-5 shrink-0" />
      )}
    </button>
  )
}
