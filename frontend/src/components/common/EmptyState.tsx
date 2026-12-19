import type { ComponentPropsWithRef } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Button, type ButtonProps } from './Button'

export type EmptyStateProps = Omit<ComponentPropsWithRef<'div'>, 'children' | 'dangerouslySetInnerHTML'> & {
  title: string
  headingAs?: 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
  description?: string
  illustrationSrc?: string
  illustrationAlt?: string
  icon?: LucideIcon
  primaryAction?: ButtonProps
  secondaryAction?: ButtonProps
}

// The parent selects this view only after confirming an empty result.
export function EmptyState({
  title,
  headingAs: Heading = 'h2',
  description,
  illustrationSrc,
  illustrationAlt = '',
  icon: Icon,
  primaryAction,
  secondaryAction,
  className,
  ...props
}: EmptyStateProps) {
  const classes = [
    'flex min-w-0 flex-col items-center gap-4 rounded-card bg-surface px-4 py-8 text-center wrap-anywhere sm:px-8 sm:py-12',
    className,
  ].filter(Boolean).join(' ')

  return (
    <div {...props} className={classes}>
      {illustrationSrc ? (
        <img
          src={illustrationSrc}
          alt={illustrationAlt}
          width={512}
          height={512}
          className="h-auto w-32 max-w-full object-contain sm:w-40"
        />
      ) : Icon && (
        <span className="rounded-full bg-surface-soft p-4 text-brand">
          <Icon aria-hidden="true" className="size-8" />
        </span>
      )}
      <div className="w-full max-w-lg space-y-2">
        <Heading className="text-xl font-semibold text-brand sm:text-2xl">{title}</Heading>
        {description && <p className="text-body text-muted">{description}</p>}
      </div>
      {(primaryAction || secondaryAction) && (
        <div className="mt-2 flex w-full flex-col justify-center gap-3 sm:flex-row sm:flex-wrap">
          {primaryAction && <Button {...primaryAction} />}
          {secondaryAction && <Button variant="secondary" {...secondaryAction} />}
        </div>
      )}
    </div>
  )
}
