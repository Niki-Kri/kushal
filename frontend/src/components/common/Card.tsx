import type { ComponentPropsWithoutRef, ReactNode } from 'react'

const variants = {
  default: 'bg-surface shadow-card',
  outlined: 'border border-muted/30 bg-surface',
  soft: 'bg-surface-soft',
}

export type CardProps = ComponentPropsWithoutRef<'div'> & {
  as?: 'div' | 'section' | 'article'
  variant?: keyof typeof variants
  header?: ReactNode
  footer?: ReactNode
}

export function Card({
  as: Container = 'div',
  variant = 'default',
  header,
  children,
  footer,
  className,
  ...props
}: CardProps) {
  const classes = [
    'flex min-w-0 flex-col gap-4 rounded-card p-4 text-ink wrap-anywhere sm:p-6',
    variants[variant],
    className,
  ].filter(Boolean).join(' ')

  return (
    <Container {...props} className={classes}>
      {header}
      {children}
      {footer}
    </Container>
  )
}
