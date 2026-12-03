import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { isModeSwitch, storedMode, workModeAvailable } from '@/lib/desktop-agent'

/**
 * Desktop build only: the home route returns to work mode when that is where
 * the user left off. An explicit switch to chat, or a home URL with a query
 * (such as drawing mode), always shows the chat home.
 */
export function DesktopHomeGate({ children }: { children: ReactNode }) {
  const location = useLocation()
  if (workModeAvailable() && storedMode() === 'work' && !isModeSwitch(location.state) && !location.search) {
    return <Navigate to="/work" replace />
  }
  return <>{children}</>
}
