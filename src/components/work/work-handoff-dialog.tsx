import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { Send } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { useWork } from '@/store/work'
import { saveDraft } from './work-drafts'
import { workErrorMessage } from './work-errors'

/**
 * Hands a task off to a new one: the model writes a self-contained prompt
 * for the goal from the conversation, and the new task opens with it as the
 * draft to review before sending.
 */
export function HandoffDialog({ task, onClose }: { task: { id: string; title: string } | null; onClose: () => void }) {
  const { t } = useTranslation('work')
  const navigate = useNavigate()
  const [goal, setGoal] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (task) setGoal('') }, [task])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!task || !goal.trim() || busy) return
    setBusy(true)
    try {
      const { sessionId, draft } = await useWork.getState().handoff(task.id, goal.trim())
      saveDraft(sessionId, draft)
      onClose()
      navigate(`/work/${encodeURIComponent(sessionId)}`)
      toast.success(t('handoff.ready'))
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally { setBusy(false) }
  }

  return (
    <Dialog open={task !== null} onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent size="md">
        <form onSubmit={(event) => void submit(event)} data-work-handoff>
          <DialogHeader>
            <DialogTitle>{t('handoff.title')}</DialogTitle>
            <DialogDescription>{t('handoff.body', { name: task?.title || t('session.untitled') })}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Textarea autoFocus value={goal} maxLength={4_000} rows={4} onChange={(event) => setGoal(event.target.value)}
              placeholder={t('handoff.placeholder')} aria-label={t('handoff.goal')} className="min-h-[6.5rem] text-[13.5px]"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit() }
              }} />
            <p className="mt-2 text-[11.5px] leading-snug text-[var(--color-fg-subtle)]">{busy ? t('handoff.writing') : t('handoff.hint')}</p>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>{t('settings.cancel')}</Button>
            <Button type="submit" loading={busy} disabled={!goal.trim()} leadingIcon={<Send size={14} aria-hidden />}>{t('handoff.start')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
