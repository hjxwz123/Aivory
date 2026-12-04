import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { audioApi } from '@/api/endpoints'
import { toast } from '@/hooks/use-toast'
import { encodeWavFromBlob } from '@/lib/audio'
import { startVoiceStream, type VoiceStreamController } from '@/lib/audio-stream'
import { browserSpeechSupported, speechLangFor, startBrowserSpeech } from '@/lib/browser-speech'
import { loadSttCapability, resolveSpeechEngine, speechEnginePreference, type SttCapability } from '@/lib/speech-recognition'
import { blockReload } from '@/lib/sync-guards'
import { userCan } from '@/lib/user-permissions'
import { useAuth } from '@/store/auth'

type VoicePhase = 'idle' | 'connecting' | 'recording' | 'transcribing'
type Capture = { abort: AbortController; controls?: VoiceStreamController; partial: string }

export function useWorkVoice(enabled: boolean, draftKey: string | undefined, onTranscript: (text: string) => void) {
  const { t, i18n } = useTranslation('work')
  const user = useAuth((state) => state.user)
  const userId = user?.id
  const allowed = Boolean(userId && userCan(user, 'allow_voice_transcription'))
  const [capability, setCapability] = useState<{ userId: string; value: SttCapability } | null>(null)
  const [phase, setPhase] = useState<VoicePhase>('idle')
  const [preview, setPreview] = useState('')
  const captureRef = useRef<Capture | null>(null)
  const [browserSupported] = useState(browserSpeechSupported)
  const stt = allowed && capability?.userId === userId ? capability?.value : undefined
  const engine = stt ? resolveSpeechEngine(speechEnginePreference(user?.settings), { serverEnabled: stt.enabled, browserSupported }) : null

  useEffect(() => {
    if (!allowed || !userId) return
    let current = true
    void loadSttCapability(userId).then((value) => { if (current) setCapability({ userId, value }) })
    return () => { current = false }
  }, [allowed, userId])

  const active = phase !== 'idle'
  useEffect(() => { if (active) return blockReload() }, [active])

  useLayoutEffect(() => {
    setPhase('idle')
    setPreview('')
    return () => {
      const capture = captureRef.current
      captureRef.current = null
      capture?.abort.abort()
      capture?.controls?.cancel()
    }
  }, [allowed, draftKey, enabled, userId])

  function finish(capture: Capture, text = capture.partial) {
    if (captureRef.current !== capture) return
    captureRef.current = null
    setPhase('idle')
    setPreview('')
    if (text.trim()) onTranscript(text.trim())
  }

  async function transcribeClip(capture: Capture, blob: Blob, durationMs: number) {
    try {
      let file = blob
      let filename = blob.type.includes('mp4') ? 'audio.mp4' : blob.type.includes('ogg') ? 'audio.ogg' : 'audio.webm'
      try {
        file = await encodeWavFromBlob(blob)
        filename = 'audio.wav'
      } catch { /* Send the original recording if the browser cannot decode it. */ }
      if (capture.abort.signal.aborted) return
      const { text } = await audioApi.transcribe(file, filename, durationMs, capture.abort.signal)
      finish(capture, text)
    } catch (error) {
      if (captureRef.current !== capture) return
      const code = error instanceof ApiError ? (error.body as { code?: string } | null)?.code : undefined
      toast.error(code === 'insufficient_credits' ? t('voice.insufficientCredits') : error instanceof ApiError ? error.message : t('voice.failed'))
      finish(capture)
    }
  }

  async function recordClip(capture: Capture) {
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) throw new Error('unsupported')
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const release = () => stream.getTracks().forEach((track) => track.stop())
    if (captureRef.current !== capture) { release(); return }
    try {
      const recorder = new MediaRecorder(stream)
      const chunks: Blob[] = []
      const started = performance.now()
      const stop = () => { if (recorder.state !== 'inactive') recorder.stop() }
      capture.controls = { stop, cancel: () => {
        recorder.ondataavailable = recorder.onstop = recorder.onerror = null
        stop()
        release()
      } }
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
      recorder.onerror = () => {
        release()
        if (captureRef.current === capture) toast.error(t('voice.failed'))
        finish(capture)
      }
      recorder.onstop = () => {
        release()
        if (captureRef.current !== capture) return
        if (!chunks.length) { finish(capture); return }
        setPhase('transcribing')
        void transcribeClip(capture, new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }), performance.now() - started)
      }
      recorder.start()
      setPhase('recording')
    } catch {
      release()
      throw new Error('unsupported')
    }
  }

  async function toggle() {
    if (!enabled || !allowed || !engine || phase === 'transcribing') return
    const current = captureRef.current
    if (current) {
      if (current.controls) {
        setPhase('transcribing')
        current.controls.stop()
      } else {
        current.abort.abort()
        finish(current)
      }
      return
    }

    const capture: Capture = { abort: new AbortController(), partial: '' }
    captureRef.current = capture
    setPhase('connecting')
    const onReady = () => { if (captureRef.current === capture) setPhase('recording') }
    const onPartial = (text: string) => {
      if (captureRef.current !== capture) return
      capture.partial = text
      setPreview(text)
    }
    const onEnd = () => finish(capture)
    try {
      if (engine === 'browser') {
        capture.controls = startBrowserSpeech(speechLangFor(i18n?.resolvedLanguage ?? i18n?.language), {
          onStart: onReady, onPartial, onEnd, onFinal: (text) => finish(capture, text || capture.partial),
          onError: (error) => { if (captureRef.current === capture) toast.error(t(`voice.${error}`)) },
        })
      } else if (stt?.provider === 'volcano') {
        const controls = await startVoiceStream({
          onReady, onPartial, onClose: onEnd,
          onFinal: (text, code) => {
            if (captureRef.current !== capture) return
            if (code === 'credits_exhausted') toast.error(t('voice.creditsExhausted'))
            finish(capture, text || capture.partial)
          },
          onError: (_message, code) => {
            if (captureRef.current === capture) toast.error(t(code === 'insufficient_credits' ? 'voice.insufficientCredits' : 'voice.failed'))
          },
        })
        if (captureRef.current === capture) capture.controls = controls
        else controls.cancel()
      } else {
        await recordClip(capture)
      }
    } catch (error) {
      if (captureRef.current !== capture) return
      const key = engine === 'browser' || (error instanceof Error && error.message === 'unsupported') ? 'voice.unsupported'
        : error instanceof Error && error.name === 'NotFoundError' ? 'voice.no-microphone' : 'voice.permission'
      toast.error(t(key))
      finish(capture)
    }
  }

  return { active, allowed, available: Boolean(engine), phase, preview, toggle }
}
