import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from '@/components/icons'
import styles from './user-message-content.module.css'

/** Limit long questions by their rendered height, including Markdown and math. */
export function UserMessageContent({ text, children }: { text: string; children: ReactNode }) {
  const { t } = useTranslation('chat')
  const id = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ text: string | null; collapsible: boolean; height: number }>({ text: null, collapsible: false, height: 0 })
  const { collapsible, height } = size
  const [disclosure, setDisclosure] = useState({ text, expanded: false })
  const expanded = disclosure.text === text && disclosure.expanded

  useLayoutEffect(() => {
    const root = rootRef.current
    const content = contentRef.current
    if (!root || !content) return
    const measure = () => {
      const style = getComputedStyle(root)
      const lines = Number(style.getPropertyValue('--user-message-preview-lines')) || 6
      const limit = parseFloat(style.lineHeight) * lines
      // Entrance/view-transition transforms change the painted rectangle, not
      // layout height. Measure layout so expansion and clipping agree.
      const height = content.offsetHeight
      const collapsible = height > limit + 1
      setSize((last) => last.text === text && last.height === height && last.collapsible === collapsible ? last : { text, height, collapsible })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(content)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [text])

  return <div ref={rootRef} className={styles.root} data-user-message-content>
    <div
      id={id}
      className={styles.viewport}
      style={collapsible ? { '--user-message-full-height': `${height}px` } as CSSProperties : undefined}
      data-user-message-viewport
      data-measuring={size.text !== text}
      data-collapsible={collapsible}
      data-collapsed={collapsible && !expanded}
      onFocusCapture={() => { if (collapsible && !expanded) setDisclosure({ text, expanded: true }) }}
    >
      <div ref={contentRef} className={styles.content}>{children}</div>
    </div>
    {collapsible ? <button
      type="button"
      aria-expanded={expanded}
      aria-controls={id}
      className={styles.toggle}
      data-user-message-toggle
      onClick={() => setDisclosure({ text, expanded: !expanded })}
    >
      <span>{expanded ? t('message.collapse') : t('message.expandAll')}</span>
      <ChevronDown size={14} aria-hidden className={styles.chevron} />
    </button> : null}
  </div>
}
