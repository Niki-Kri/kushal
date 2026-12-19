import type { ComponentPropsWithRef } from 'react'

const shapes = {
  text: 'h-[1em] rounded-control',
  circle: 'w-12 aspect-square shrink-0 rounded-full',
  rectangle: 'h-32 rounded-control',
  card: 'h-48 rounded-card',
}

type SpanProps = ComponentPropsWithRef<'span'>

export type SkeletonProps = Omit<
  SpanProps,
  | keyof React.DOMAttributes<HTMLSpanElement>
  | keyof React.AriaAttributes
  | 'role' | 'tabIndex' | 'contentEditable' | 'autoFocus' | 'inert'
> & {
  shape?: keyof typeof shapes
}

// Announce loading once on the enclosing region, never on each placeholder.
export function Skeleton({ shape = 'text', className, ...props }: SkeletonProps) {
  const classes = [
    'pointer-events-none block max-w-full bg-sage/25 motion-safe:animate-pulse',
    shapes[shape],
    className,
  ].filter(Boolean).join(' ')

  return <span {...props} aria-hidden="true" inert className={classes} />
}
