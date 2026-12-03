import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, RefreshCw } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { cn } from '@/lib/utils'

const CHUNK_RELOAD_KEY = 'aivory.chunkReloadAt'

/** A lazily loaded chunk that no longer exists, typically after a redeploy. */
function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'ChunkLoadError' ||
    /dynamically imported module|Importing a module script failed|error loading dynamically imported|Unable to preload CSS/i.test(error.message)
}

/** Reload at most once per minute so a genuinely missing chunk cannot loop. */
function reloadForNewDeployment(): boolean {
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0)
    if (Date.now() - last < 60_000) return false
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()))
  } catch {
    return false
  }
  window.location.reload()
  return true
}

interface RouteErrorBoundaryProps {
  /** Clears the error when it changes (e.g. the route path or settings tab). */
  resetKey?: string
  /** `screen` fills the content area; `panel` fits inside a dialog pane. */
  size?: 'screen' | 'panel'
  children: ReactNode
}

interface RouteErrorBoundaryState {
  error: Error | null
  revision: number
}

/**
 * Contains a render-time crash to the surface that threw, so the shell
 * (sidebar, navigation, dialogs) stays usable and the user can retry or leave.
 */
export class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = { error: null, revision: 0 }

  static getDerivedStateFromError(error: Error): Partial<RouteErrorBoundaryState> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[route] surface crashed', error, info.componentStack)
    if (isChunkLoadError(error)) reloadForNewDeployment()
  }

  componentDidUpdate(previous: RouteErrorBoundaryProps) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.retry()
  }

  private retry = () => {
    this.setState((state) => ({ error: null, revision: state.revision + 1 }))
  }

  render() {
    const { error, revision } = this.state
    if (!error) return <Fragment key={revision}>{this.props.children}</Fragment>
    return <RouteErrorFallback chunk={isChunkLoadError(error)} size={this.props.size ?? 'screen'} onRetry={this.retry} />
  }
}

export function RouteErrorFallback({ chunk, size, onRetry }: { chunk: boolean; size: 'screen' | 'panel'; onRetry: () => void }) {
  const { t } = useTranslation('common')
  return (
    <div className={cn('flex min-h-0 w-full flex-1 items-center justify-center overflow-auto', size === 'screen' ? 'min-h-[60vh] p-6' : 'p-4')}>
      <EmptyState
        role="alert"
        size={size === 'screen' ? 'page' : 'panel'}
        tone="danger"
        icon={<AlertTriangle size={20} aria-hidden />}
        title={chunk ? t('errorBoundary.updatedTitle') : t('errorBoundary.title')}
        description={chunk ? t('errorBoundary.updatedBody') : t('errorBoundary.body')}
        action={(
          <div className="flex flex-wrap items-center justify-center gap-2">
            {chunk ? null : (
              <Button variant="secondary" size="sm" leadingIcon={<RefreshCw size={14} aria-hidden />} onClick={onRetry}>
                {t('actions.tryAgain')}
              </Button>
            )}
            <Button variant={chunk ? 'primary' : 'ghost'} size="sm" onClick={() => window.location.reload()}>
              {t('startup.reload')}
            </Button>
          </div>
        )}
      />
    </div>
  )
}
