import { create } from 'zustand'
import { useAuth } from './auth'
import type { ApiRecording } from '@/api/types'

export const useRecordings = create<{
  current: { id: string; name: string } | null
  change: { id: string; status: ApiRecording['status']; error?: string } | null
}>(() => ({ current: null, change: null }))

export function openRecording(id: string, name: string) {
  useRecordings.setState({ current: { id, name } })
}

export function recordingChanged(id: string, status: ApiRecording['status'], error?: string) {
  useRecordings.setState({ change: { id, status, error } })
}

useAuth.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id) useRecordings.setState({ current: null, change: null })
})
