import { type ReactNode, useEffect, useRef, useState } from 'react'
import { duration } from '@/lib/design-tokens'
import { cn } from '@/lib/utils'

export function SidebarDisclosure({
  id,
  expanded,
  children,
}: {
  id: string
  expanded: boolean
  children: () => ReactNode
}) {
  const renderedRef = useRef(expanded)
  const [rendered, setRendered] = useState(expanded)
  const [visible, setVisible] = useState(expanded)
  // Mount on the opening render so the parent can find the active row, and
  // keep the list in place until its closing transition finishes.
  const shouldRender = expanded || rendered

  useEffect(() => {
    let firstFrame = 0
    let secondFrame = 0
    let unmountTimer: number | undefined

    if (expanded) {
      if (renderedRef.current) {
        setVisible(true)
      } else {
        renderedRef.current = true
        setRendered(true)
        setVisible(false)
        firstFrame = window.requestAnimationFrame(() => {
          secondFrame = window.requestAnimationFrame(() => setVisible(true))
        })
      }
    } else {
      setVisible(false)
      unmountTimer = window.setTimeout(() => {
        renderedRef.current = false
        setRendered(false)
      }, duration.base + duration.instant)
    }

    return () => {
      window.cancelAnimationFrame(firstFrame)
      window.cancelAnimationFrame(secondFrame)
      if (unmountTimer !== undefined) window.clearTimeout(unmountTimer)
    }
  }, [expanded])

  return (
    <div
      id={id}
      aria-hidden={!expanded}
      inert={!expanded}
      onTransitionEnd={(event) => {
        if (event.currentTarget !== event.target || expanded) return
        renderedRef.current = false
        setRendered(false)
      }}
      className={cn(
        'grid transition-[grid-template-rows,opacity] duration-[var(--duration-base)] ease-[var(--ease-out)] motion-reduce:transition-none',
        visible
          ? 'grid-rows-[1fr] opacity-100'
          : 'pointer-events-none grid-rows-[0fr] opacity-0',
      )}
    >
      {shouldRender ? <div className="min-h-0 overflow-hidden">{children()}</div> : null}
    </div>
  )
}
