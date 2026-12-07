import * as ToastPrimitive from '@radix-ui/react-toast'
import { createPortal } from 'react-dom'
import { DangerSolid, InfoSolid, SuccessSolid, WarningSolid, X } from '@/components/icons'
import { useTranslation } from 'react-i18next'
import { useToastStore } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'

// A bare solid glyph tinted by tone: no chip behind it, so it sits on the text
// baseline instead of floating in its own coloured box.
const variantStyles = {
  info: { icon: InfoSolid, tone: 'text-[var(--color-info)]' },
  success: { icon: SuccessSolid, tone: 'text-[var(--color-accent)]' },
  warning: { icon: WarningSolid, tone: 'text-[var(--color-warning)]' },
  danger: { icon: DangerSolid, tone: 'text-[var(--color-danger)]' },
} as const

/**
 * Mount once at the root. Reads from the Zustand toast store.
 *
 * Layout: icon | text | close on one grid row. The icon and close button sit
 * in boxes as tall as the first text line (20px), so all three share a
 * centre line whether the toast has one line or several.
 */
export function Toaster() {
  const toasts = useToastStore((s) => s.toasts)
  const dismiss = useToastStore((s) => s.dismiss)
  const { t } = useTranslation('common')

  return (
    // The store owns dismiss timing. We give Radix a very large finite duration
    // so its internal scheduler doesn't fight ours.
    <ToastPrimitive.Provider swipeDirection="right" duration={1000 * 60 * 60 * 24}>
      {toasts.map((toast) => {
        const { icon: Icon, tone } = variantStyles[toast.variant ?? 'info']
        const lead = toast.title ?? (typeof toast.description === 'string' ? toast.description : undefined)
        const body = toast.title ? toast.description : typeof toast.description === 'string' ? undefined : toast.description
        return (
          <ToastPrimitive.Root
            key={toast.id}
            open={toast.open}
            duration={1000 * 60 * 60 * 24}
            onOpenChange={(o) => !o && dismiss(toast.id)}
            className={cn(
              // Important: Radix sets pointer-events: none inline on toasts that were
              // open before a modal dialog. They show above its overlay, so they must
              // stay clickable; the viewport is a dismissable branch, so the dialog stays open.
              'group/toast !pointer-events-auto',
              'grid w-[min(22.5rem,calc(100vw-1rem))] grid-cols-[1rem_minmax(0,1fr)_1.5rem] items-start gap-x-2.5',
              'rounded-[14px] border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)]',
              'py-3 pl-3.5 pr-2.5 shadow-[var(--shadow-lg)]',
              'data-[state=open]:animate-[slide-up_var(--duration-base)_var(--ease-out)]',
              'data-[state=closed]:animate-[fade-out_var(--duration-fast)_var(--ease-in)]',
              'data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)]',
              'data-[swipe=cancel]:translate-x-0 data-[swipe=cancel]:transition-transform',
              'data-[swipe=end]:animate-[fade-out_var(--duration-fast)_var(--ease-in)]',
            )}
          >
            <span className={cn('flex h-5 items-center', tone)}>
              <Icon size={16} aria-hidden />
            </span>
            <div className="min-w-0">
              {lead ? (
                <ToastPrimitive.Title className="break-words text-[13.5px] font-medium leading-5 text-[var(--color-fg)] [overflow-wrap:anywhere]">
                  {lead}
                </ToastPrimitive.Title>
              ) : null}
              {body ? (
                <ToastPrimitive.Description className={cn('break-words text-[12.5px] leading-[1.125rem] text-[var(--color-fg-muted)] [overflow-wrap:anywhere]', lead && 'mt-0.5')}>
                  {body}
                </ToastPrimitive.Description>
              ) : null}
              {toast.action ? (
                <ToastPrimitive.Action
                  altText={toast.action.label}
                  onClick={toast.action.onClick}
                  className="mt-1.5 inline-flex items-center text-[12.5px] font-medium text-[var(--color-accent)] hover:text-[var(--color-accent-hover)]"
                >
                  {toast.action.label}
                </ToastPrimitive.Action>
              ) : null}
            </div>
            <ToastPrimitive.Close
              aria-label={t('aria.dismiss')}
              className="-my-0.5 inline-flex size-6 items-center justify-center rounded-[7px] text-[var(--color-fg-subtle)] transition-colors hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
            >
              <X size={14} aria-hidden />
            </ToastPrimitive.Close>
          </ToastPrimitive.Root>
        )
      })}
      {/* #root is position: fixed, a stacking context of its own, so inside it
          z-80 cannot rise above dialogs portalled to <body> at z-60: their
          blurred overlay covered every toast. The viewport joins them in <body>. */}
      {createPortal(
        <ToastPrimitive.Viewport
          className={cn(
            'fixed z-[80] bottom-4 right-4 max-sm:bottom-2 max-sm:right-2 max-sm:left-2',
            'flex flex-col items-end gap-2 outline-none max-sm:items-stretch',
          )}
        />,
        document.body,
      )}
    </ToastPrimitive.Provider>
  )
}
