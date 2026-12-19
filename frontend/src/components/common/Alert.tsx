import type { ComponentPropsWithRef, ReactNode } from 'react'
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react'
import { Button } from './Button'

const variants = {
  success: { Icon: CircleCheck, styles: 'bg-surface-soft border-success/30 text-success' },
  warning: { Icon: TriangleAlert, styles: 'bg-canvas border-accent text-warning' },
  error: { Icon: CircleAlert, styles: 'bg-surface border-error/40 text-error' },
  information: { Icon: Info, styles: 'bg-surface border-info/30 text-info' },
}

export type AlertProps = Omit<ComponentPropsWithRef<'div'>, 'role' | 'aria-live'> & {
  children: ReactNode
  variant?: keyof typeof variants
  announcement?: 'status' | 'alert'
  action?: ReactNode
  /** Hide this message locally. Persisted care alerts have a separate lifecycle. */
  onDismiss?: () => void
  dismissLabel?: string
}

export function Alert({
  variant = 'information',
  title,
  children,
  announcement,
  action,
  onDismiss,
  dismissLabel = 'Dismiss message',
  className,
  ...props
}: AlertProps) {
  const { Icon, styles } = variants[variant]
  const classes = [
    'flex min-w-0 items-start gap-3 rounded-card border p-4 text-body wrap-anywhere sm:p-5',
    styles,
    className,
  ].filter(Boolean).join(' ')

  return (
    <div {...props} className={classes}>
      <Icon aria-hidden="true" className="mt-0.5 size-6 shrink-0" />
      <div className="min-w-0 flex-1">
        <div role={announcement}>
          {title && <p className="mb-1 font-semibold">{title}</p>}
          <div className="text-ink">{children}</div>
        </div>
        {(action != null || onDismiss) && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-ink">
            {action}
            {onDismiss && (
              <Button variant="ghost" size="sm" onClick={onDismiss}>
                {dismissLabel}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
