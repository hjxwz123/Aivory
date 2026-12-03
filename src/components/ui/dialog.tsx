import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from '@/components/icons'
import { createContext, forwardRef, useContext, useEffect, useLayoutEffect, useRef, type ComponentPropsWithoutRef, type ElementRef, type HTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'
import { SceneOrnament } from '@/components/chat/home-scene'
import { cn } from '@/lib/utils'
import { useQuietSurface } from '@/contexts/quiet-surface'
import { useButtonDensity } from '@/contexts/button-density'
import { useSurfaceViewport } from '@/hooks/use-app-viewport'
import { useMobileLayout } from '@/hooks/use-mobile-layout'
import { MobilePanelSurface, type MobilePanelPresentation } from './mobile-panel'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close
export const DialogPortal = DialogPrimitive.Portal

export const DialogOverlay = forwardRef<
  ElementRef<typeof DialogPrimitive.Overlay>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(function DialogOverlay({ className, ...rest }, ref) {
  return (
    <DialogPrimitive.Overlay
      ref={ref}
      className={cn(
        'fixed inset-0 z-[60] bg-[var(--color-overlay)] backdrop-blur-[2px]',
        'data-[state=open]:animate-[fade-in_220ms_var(--ease-out)]',
        'data-[state=closed]:animate-[fade-out_140ms_var(--ease-in)]',
        className,
      )}
      {...rest}
    />
  )
})

type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | 'full'
type DialogPresentation = 'modal' | 'drawer' | 'fullscreen'

const dialogPresentationContext = createContext<DialogPresentation>('modal')

export interface DialogContentProps
  extends ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  size?: DialogSize
  /** Opens this content as a right-side editor drawer instead of a centered modal. */
  presentation?: DialogPresentation
  /** Use the full safe visible area on narrow screens. */
  mobileFullscreen?: boolean
  /** Dedicated touch surface; editor drawers use fullscreen automatically. */
  mobilePresentation?: MobilePanelPresentation | 'modal'
  /** Explicitly choose the scroll owner; omitted preserves existing layouts. */
  scrollMode?: 'body' | 'content'
  showClose?: boolean
  closeDisabled?: boolean
  /** Exclude this dialog and its overlay from page-feedback screenshots. */
  captureIgnore?: boolean
}

const sizeMap: Record<DialogSize, string> = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  full: 'max-w-[min(96vw,72rem)]',
}

interface DialogDimensions {
  width: number
  height: number
}

function readDialogDimensions(node: HTMLElement): DialogDimensions {
  // offsetWidth/offsetHeight describe the layout box and are not distorted by
  // the transform used for the resize transition itself.
  return { width: node.offsetWidth, height: node.offsetHeight }
}

function dialogDimensionsChanged(before: DialogDimensions, next: DialogDimensions): boolean {
  return Math.abs(before.width - next.width) > 0.5 || Math.abs(before.height - next.height) > 0.5
}

function animateDialogResize(
  node: HTMLElement,
  before: DialogDimensions,
  next: DialogDimensions,
  reducedMotion: MediaQueryList,
): Animation | null {
  if (!dialogDimensionsChanged(before, next) || reducedMotion.matches || before.width <= 0 || before.height <= 0 || next.width <= 0 || next.height <= 0) return null
  return node.animate(
    [
      { transform: `scale(${before.width / next.width}, ${before.height / next.height})` },
      { transform: 'scale(1)' },
    ],
    { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  )
}

export const DialogContent = forwardRef<
  ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(function DialogContent({ className, size = 'md', presentation = 'modal', mobileFullscreen = false, mobilePresentation, scrollMode, showClose = true, closeDisabled = false, captureIgnore = false, children, ...rest }, ref) {
  const quiet = useQuietSurface()
  const { t } = useTranslation('common')
  const viewport = useSurfaceViewport()
  const mobile = useMobileLayout()
  const mobilePanel = mobile && mobilePresentation !== 'modal'
    ? mobilePresentation ?? (mobileFullscreen || presentation === 'drawer' ? 'fullscreen' : undefined)
    : undefined
  const effectivePresentation = mobilePanel ? 'fullscreen' : presentation
  const contentRef = useRef<ElementRef<typeof DialogPrimitive.Content>>(null)
  const previousDimensionsRef = useRef<DialogDimensions | null>(null)
  const reducedMotionRef = useRef<MediaQueryList | null>(null)
  const resizeAnimationRef = useRef<Animation | null>(null)
  const viewportKey = `${viewport.left}:${viewport.top}:${viewport.width}:${viewport.height}`
  const previousViewportRef = useRef(viewportKey)

  function transitionFromPreviousSize(node: HTMLElement, next: DialogDimensions) {
    let before = previousDimensionsRef.current
    previousDimensionsRef.current = next
    if (effectivePresentation !== 'modal' || previousViewportRef.current !== viewportKey) {
      previousViewportRef.current = viewportKey
      resizeAnimationRef.current?.cancel()
      resizeAnimationRef.current = null
      return
    }
    // ResizeObserver also runs after React's layout effects. Ignore its
    // duplicate same-size notification so it cannot cancel the tab animation
    // that was just started above.
    if (!before || !dialogDimensionsChanged(before, next)) return
    const runningAnimation = resizeAnimationRef.current
    if (runningAnimation) {
      // Continue from the currently painted dimensions when tabs or async
      // content resize repeatedly before the previous transition has ended.
      // This avoids snapping back to the previous transition's start size.
      const currentRect = node.getBoundingClientRect()
      before = { width: currentRect.width, height: currentRect.height }
      runningAnimation.cancel()
    }
    const animation = animateDialogResize(
      node,
      before,
      next,
      reducedMotionRef.current ?? window.matchMedia('(prefers-reduced-motion: reduce)'),
    )
    resizeAnimationRef.current = animation
    if (animation) {
      const clear = () => {
        if (resizeAnimationRef.current === animation) resizeAnimationRef.current = null
      }
      animation.addEventListener('finish', clear, { once: true })
      animation.addEventListener('cancel', clear, { once: true })
    }
  }

  // Capture React-driven layout changes before the browser paints. This is
  // important for tabs: the old geometry exists in the previous commit, while
  // ResizeObserver alone only reports after the new geometry is already live.
  useLayoutEffect(() => {
    const node = contentRef.current
    if (!node) return
    reducedMotionRef.current ??= window.matchMedia('(prefers-reduced-motion: reduce)')
    transitionFromPreviousSize(node, readDialogDimensions(node))
  })

  // Async content (validation text, loading results, images) can resize a
  // dialog without a React render in this component. Keep the observer as a
  // second path for those changes, while the layout effect handles tab swaps.
  useLayoutEffect(() => {
    const node = contentRef.current
    if (!node || effectivePresentation !== 'modal' || typeof ResizeObserver === 'undefined') return
    reducedMotionRef.current ??= window.matchMedia('(prefers-reduced-motion: reduce)')
    const observer = new ResizeObserver(() => {
      transitionFromPreviousSize(node, readDialogDimensions(node))
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      resizeAnimationRef.current?.cancel()
      resizeAnimationRef.current = null
    }
  }, [effectivePresentation, viewportKey])

  function setContentRef(node: ElementRef<typeof DialogPrimitive.Content> | null) {
    contentRef.current = node
    if (typeof ref === 'function') ref(node)
    else if (ref) ref.current = node
  }

  return (
    <DialogPortal>
      <DialogOverlay data-feedback-capture-ignore={captureIgnore ? '' : undefined} />
      <MobilePanelSurface
        ref={setContentRef}
        mobilePresentation={mobilePanel}
        data-slot="dialog-content"
        data-dialog-presentation={effectivePresentation}
        data-viewport-narrow={viewport.width < 640 ? 'true' : undefined}
        data-scroll-mode={scrollMode}
        data-compact-scroll={scrollMode === 'body' && viewport.height < 240 ? 'true' : undefined}
        data-feedback-capture-ignore={captureIgnore ? '' : undefined}
        className={cn(
          // Positioning uses the independent `translate` property. Entrance
          // and resize animations can then scale the surface without ever
          // replacing the transform responsible for keeping it centered.
          'viewport-dialog fixed left-1/2 top-1/2 z-[60] [translate:-50%_-50%] w-[min(96vw,calc(var(--surface-viewport-width,100vw)-2rem))]',
          sizeMap[size],
          // Never exceed the viewport. Modal bodies scroll independently; a
          // drawer overrides this below so the complete editor flows as one
          // document and its actions are reached after the form content.
          'flex min-h-0 min-w-0 flex-col max-h-[calc(var(--surface-viewport-height,100dvh)-2rem)] overflow-x-hidden',
          'bg-[var(--color-surface)]',
          effectivePresentation === 'modal' && 'rounded-popup border border-[var(--color-border)]',
          quiet && 'border-0',
          'shadow-[var(--shadow-xl)]',
          'data-[state=open]:animate-[pop-in_220ms_var(--ease-out)]',
          'data-[state=closed]:animate-[fade-out_140ms_var(--ease-in)]',
          'focus-visible:outline-none',
          // Drawer overrides come last so the base modal dimensions and
          // centered transform cannot win in Tailwind's class merge.
          effectivePresentation === 'drawer' && [
            'right-0 left-auto top-0 h-dvh w-[min(var(--surface-viewport-width,100vw),40rem)] max-w-none max-h-none [translate:0_0] rounded-none border-0',
            'overflow-y-auto overscroll-contain',
            'data-[state=open]:animate-[sheet-in-r_280ms_var(--ease-out)]',
            'data-[state=closed]:animate-[sheet-out-r_180ms_var(--ease-in)]',
          ],
          effectivePresentation === 'fullscreen' && 'w-full max-w-none rounded-none border-0 [translate:0_0]',
          className,
        )}
        {...rest}
      >
        {showClose && (
          <DialogPrimitive.Close
            aria-label={t('aria.close')}
            disabled={closeDisabled}
            className={cn(
              'absolute right-3 top-3 z-10 inline-flex items-center justify-center size-8 rounded-[8px]',
              'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)]',
              'transition-colors duration-150',
              'focus-visible:outline-none focus-visible:text-[var(--color-fg)] focus-visible:bg-[var(--color-bg-muted)]',
              'disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-40',
            )}
          >
            <X size={16} aria-hidden />
          </DialogPrimitive.Close>
        )}
        <dialogPresentationContext.Provider value={effectivePresentation}>
          {children}
        </dialogPresentationContext.Provider>
      </MobilePanelSurface>
    </DialogPortal>
  )
})

export function DialogHeader({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const presentation = useContext(dialogPresentationContext)
  return <div data-slot="dialog-header" className={cn('relative shrink-0 min-w-0 px-6 pt-4 pb-3', presentation === 'drawer' && 'pr-14', className)} {...rest}>
    <SceneOrnament surface="dialog" />
    {children}
  </div>
}

export function DialogBody({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  // Modal bodies take the slack between header/footer and scroll independently.
  // Drawers deliberately use the root surface as the scroll container: form
  // actions remain in document order instead of becoming a fixed action bar.
  const bodyRef = useRef<HTMLDivElement>(null)
  const contentAnimationRef = useRef<Animation | null>(null)

  // A loading state can be replaced by real content without changing the
  // dialog's outer dimensions (for example, when both fit the same scroll
  // region). ResizeObserver cannot see that replacement, so fade the body in
  // once after a structural update. RAF coalescing prevents a burst of async
  // updates from repeatedly restarting the animation.
  useEffect(() => {
    const node = bodyRef.current
    if (!node || typeof MutationObserver === 'undefined' || typeof requestAnimationFrame === 'undefined') return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0

    const animateContentUpdate = () => {
      frame = 0
      if (reducedMotion.matches) {
        node.style.removeProperty('opacity')
        return
      }
      const current = contentAnimationRef.current
      if (current?.playState === 'running') return
      const animation = node.animate(
        [{ opacity: 0.86 }, { opacity: 1 }],
        { duration: 160, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      )
      contentAnimationRef.current = animation
      const clear = () => {
        if (contentAnimationRef.current === animation) contentAnimationRef.current = null
        node.style.removeProperty('opacity')
      }
      animation.addEventListener('finish', clear, { once: true })
      animation.addEventListener('cancel', clear, { once: true })
    }

    const observer = new MutationObserver((records) => {
      if (!records.some((record) => record.type === 'childList')) return
      if (reducedMotion.matches || contentAnimationRef.current?.playState === 'running') return
      if (frame === 0) {
        // MutationObserver runs before the next paint. Set the first frame
        // immediately so the replacement cannot flash at full opacity before
        // the RAF-driven animation starts.
        node.style.opacity = '0.86'
        frame = requestAnimationFrame(animateContentUpdate)
      }
    })
    observer.observe(node, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      if (frame !== 0) cancelAnimationFrame(frame)
      contentAnimationRef.current?.cancel()
      contentAnimationRef.current = null
      node.style.removeProperty('opacity')
    }
  }, [])

  const presentation = useContext(dialogPresentationContext)
  return <div ref={bodyRef} data-slot="dialog-body" className={cn(
    'min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-6 pb-4',
    className,
    presentation === 'drawer' && 'flex-none overflow-visible',
  )} {...rest} />
}

export function DialogFooter({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const quiet = useQuietSurface()
  const compact = useButtonDensity() === 'compact'
  const presentation = useContext(dialogPresentationContext)
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'shrink-0 min-w-0 border-t border-[var(--color-divider)] flex items-center justify-end gap-1.5 px-5 py-2.5 sm:px-6',
        !compact && '[&_button]:h-8 [&_button]:px-3 [&_button]:text-sm [&_a]:h-8 [&_a]:px-3 [&_a]:text-sm',
        !compact && 'max-sm:[&_button]:h-10 max-sm:[&_a]:h-10',
        quiet && 'border-0',
        className,
        presentation === 'drawer' && 'flex-wrap border-0 px-6 pb-6 pt-2',
      )}
      {...rest}
    />
  )
}

export const DialogTitle = forwardRef<
  ElementRef<typeof DialogPrimitive.Title>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(function DialogTitle({ className, ...rest }, ref) {
  return (
    <DialogPrimitive.Title
      ref={ref}
      className={cn('text-[1rem] font-semibold leading-6 tracking-normal text-[var(--color-fg)] [overflow-wrap:anywhere]', className)}
      {...rest}
    />
  )
})

export const DialogDescription = forwardRef<
  ElementRef<typeof DialogPrimitive.Description>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(function DialogDescription({ className, ...rest }, ref) {
  return (
    <DialogPrimitive.Description
      ref={ref}
      className={cn('text-sm text-[var(--color-fg-muted)] mt-2 leading-relaxed', className)}
      {...rest}
    />
  )
})
