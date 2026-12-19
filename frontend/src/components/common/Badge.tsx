import type { ComponentPropsWithRef } from 'react'
import type { LucideIcon } from 'lucide-react'

const variants = {
  default: 'bg-surface-soft text-ink',
  success: 'bg-surface-soft text-success',
  warning: 'bg-canvas text-warning border border-accent',
  error: 'bg-surface text-error border border-error/30',
  information: 'bg-surface text-info border border-info/30',
  neutral: 'bg-canvas text-muted',
  brand: 'bg-brand text-surface',
}

export type BadgeProps = ComponentPropsWithRef<'span'> & {
  children: string
  variant?: keyof typeof variants
  icon?: LucideIcon
}

export function Badge({
  children,
  variant = 'default',
  icon: Icon,
  className,
  ...props
}: BadgeProps) {
  const classes = [
    'inline-flex max-w-full items-center gap-1.5 rounded-full px-3 py-1 align-middle text-base font-medium leading-snug',
    variants[variant],
    className,
  ].filter(Boolean).join(' ')

  return (
    <span {...props} className={classes}>
      {Icon && <Icon aria-hidden="true" className="size-4 shrink-0" />}
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </span>
  )
}
