import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { conversationsApi } from '@/api/endpoints'
import type { ApiRecording } from '@/api/types'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'
import { recordingError, recordingStatus } from '@/lib/recording'
import { recordingChanged, useRecordings } from '@/store/recordings'

export function RecordingDialog() {
  const file = useRecordings((s) => s.current)
  if (!file) return null
  return (
    <Dialog open onOpenChange={(open) => { if (!open) useRecordings.setState({ current: null }) }}>
      <RecordingContent key={file.id} {...file} />
    </Dialog>
  )
}

function RecordingContent({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation('chat')
  const [info, setInfo] = useState<ApiRecording>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [play, setPlay] = useState(false)
  const [audio, setAudio] = useState('')
  const [txt, setTxt] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function update() {
      try {
        const next = await conversationsApi.recording(id, { signal: controller.signal, activity: 'background' })
        if (controller.signal.aborted) return
        setInfo(next)
        setFailed(false)
        if (next.status === 'ready' || next.status === 'failed') {
          recordingChanged(id, next.status, next.error_code)
        } else {
          timer = setTimeout(update, 3000)
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true)
      }
    }
    void update()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [id, refresh])

  // Defer fetching the potentially large original until playback is requested.
  useEffect(() => {
    if (!play) return
    const controller = new AbortController()
    let url = ''
    void conversationsApi.recordingAudio(id, controller.signal).then((blob) => {
      if (!controller.signal.aborted) {
        url = URL.createObjectURL(blob)
        setAudio(url)
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        setPlay(false)
        toast.error(t('recording.failedAction'))
      }
    })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [id, play, t])

  useEffect(() => {
    if (!info?.text) return
    const url = URL.createObjectURL(new Blob([info.text], { type: 'text/plain;charset=utf-8' }))
    setTxt(url)
    return () => URL.revokeObjectURL(url)
  }, [info?.text])

  async function change() {
    if (!info || busy) return
    setBusy(true)
    try {
      const cancel = info.status === 'transcribing'
      if (cancel) await conversationsApi.cancelRecording(id)
      else await conversationsApi.retryDoc(info.conversation_id, info.document_id)
      const status = cancel ? 'failed' : info.text ? 'pending' : 'transcribing'
      const error = cancel ? 'recording_cancelled' : undefined
      setInfo({ ...info, status, error_code: error })
      recordingChanged(id, status, error)
    } catch (error) {
      toast.error(recordingError(t, error) ?? t('recording.failedAction'))
    } finally {
      setBusy(false)
      setRefresh((v) => v + 1)
    }
  }

  const duration = info ? new Date(info.duration_ms).toISOString().slice(11, 19) : ''
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle className="break-all">{name}</DialogTitle>
        <DialogDescription aria-live="polite">
          {failed ? t('recording.failedAction') : info
            ? `${duration} · ${info.status === 'failed' && info.text ? t('composer.ingestFailed') : recordingStatus(t, info.status, info.error_code)}`
            : t('recording.preview')}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4">
        {info && (audio
          ? <audio controls className="w-full" src={audio} />
          : <Button variant="outline" loading={play} onClick={() => setPlay(true)}>
              {t(play ? 'recording.loading' : 'recording.listen')}
            </Button>)}
        {info?.text && <div className="max-h-[45vh] select-text overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--color-bg-muted)] p-4 text-sm leading-7">{info.text}</div>}
      </DialogBody>
      <DialogFooter>
        {txt && <a href={txt} download={name + '.txt'} className="self-center px-3 text-sm font-medium underline underline-offset-4">{t('recording.download')}</a>}
        {failed ? <Button onClick={() => setRefresh((v) => v + 1)}>{t('composer.retry')}</Button> :
          info?.can_manage && (info.status === 'failed' || info.status === 'transcribing') &&
          <Button variant="outline" loading={busy} onClick={() => void change()}>
            {t(info.status === 'transcribing' ? 'recording.cancel' : info.text ? 'composer.retry' : 'recording.retry')}
          </Button>}
      </DialogFooter>
    </DialogContent>
  )
}
