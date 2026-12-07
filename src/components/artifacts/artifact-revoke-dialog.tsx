import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Trash2, Unlink } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export interface ArtifactRevokeTarget {
  id: string
  kind: 'artifact' | 'legacy'
  fileCount: number
}

interface ArtifactRevokeDialogProps {
  target: ArtifactRevokeTarget | null
  /** `admin` words the file note for someone else's files. */
  audience: 'owner' | 'admin'
  busy: boolean
  onCancel: () => void
  onConfirm: (deleteFiles: boolean) => void
}

/**
 * Revoking an Artifact only turns its link off; its files are ordinary rows in
 * the owner's file space. The dialog says so and offers to delete them in the
 * same step, so "delete" never silently leaves the files behind.
 */
export function ArtifactRevokeDialog({ target, audience, busy, onCancel, onConfirm }: ArtifactRevokeDialogProps) {
  const { t } = useTranslation('common')
  const [deleteFiles, setDeleteFiles] = useState(false)
  const targetId = target?.id
  useEffect(() => setDeleteFiles(false), [targetId])
  const withFiles = target?.kind === 'artifact' && target.fileCount > 0
  const removing = withFiles && deleteFiles

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent size="sm" closeDisabled={busy}>
        <DialogHeader>
          <DialogTitle>{t('artifactRevoke.title')}</DialogTitle>
          <DialogDescription>
            {t(withFiles ? 'artifactRevoke.description' : 'artifactRevoke.descriptionLegacy')}
          </DialogDescription>
        </DialogHeader>
        {withFiles ? (
          <DialogBody>
            <label className="flex cursor-pointer items-start gap-3 rounded-[10px] bg-[var(--color-bg-muted)] px-3.5 py-3">
              <span className="pt-px">
                <Checkbox checked={deleteFiles} disabled={busy} onChange={(event) => setDeleteFiles(event.target.checked)} />
              </span>
              <span className="min-w-0">
                <span className="block text-[13.5px] font-medium leading-5 text-[var(--color-fg)]">
                  {t('artifactRevoke.deleteFiles', { count: target.fileCount })}
                </span>
                <span className="mt-0.5 block text-[12.5px] leading-[18px] text-[var(--color-fg-muted)]">
                  {t(audience === 'admin' ? 'artifactRevoke.deleteFilesHintAdmin' : 'artifactRevoke.deleteFilesHint')}
                </span>
              </span>
            </label>
          </DialogBody>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            {t('actions.cancel')}
          </Button>
          <Button
            variant="destructive"
            loading={busy}
            leadingIcon={removing ? <Trash2 size={14} aria-hidden /> : <Unlink size={14} aria-hidden />}
            onClick={() => onConfirm(removing)}
          >
            {t(removing ? 'artifactRevoke.confirmDelete' : 'artifactRevoke.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
