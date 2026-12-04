import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { workSharesApi, type WorkShareSnapshot } from '@/api/work-shares'
import { ShareConversationDialog } from '@/components/chat/share-conversation-dialog'
import { Share2 } from '@/components/icons'
import type { WorkMessage } from '@/lib/desktop-agent'
import { userCan } from '@/lib/user-permissions'
import { useAuth } from '@/store/auth'
import { WorkIconButton } from './work-ui'

interface WorkSessionShareProps {
  sessionId: string
  title: string
  messages: readonly WorkMessage[]
  pendingMessageId?: string
}

// A projected prompt can be truncated before the closing tag. The fallback
// session title can also flatten the same metadata onto one line.
function withoutAttachmentPaths(text: string): string {
  const start = text.search(/(?:^|\s)<attached_files>(?=\s|$)/)
  return start === -1 ? text : text.slice(0, start).trimEnd()
}

export function WorkSessionShare(props: WorkSessionShareProps) {
  const user = useAuth((state) => state.user)
  if (!user || !userCan(user, 'allow_sharing')) return null
  return <WorkShareDialog key={`${user.id}:${props.sessionId}`} {...props} />
}

function WorkShareDialog({ sessionId, title, messages, pendingMessageId }: WorkSessionShareProps) {
  const { t } = useTranslation(['work', 'chat'])
  const [open, setOpen] = useState(false)
  const snapshot = useMemo<WorkShareSnapshot>(() => ({
    title: withoutAttachmentPaths(title) || t('session.untitled'),
    messages: open ? messages.flatMap((message) => {
      const { role, blocks, timestamp } = message
      if (message.id === pendingMessageId || (role !== 'user' && role !== 'assistant')) return []
      const content = blocks.filter((block) => block.kind === 'text').map((block) => block.text).join('\n\n')
      const text = role === 'user' ? withoutAttachmentPaths(content) : content
      if (!text.trim()) return []
      return [{ role, text, created_at: Math.floor(Date.parse(timestamp) / 1000) || 0 }]
    }) : [],
  }), [open, title, messages, pendingMessageId, t])
  const canSave = snapshot.messages.length > 0

  return (
    <ShareConversationDialog
      conversationId={sessionId}
      open={open}
      onOpenChange={setOpen}
      shareApi={{ ...workSharesApi, createShare: (id) => workSharesApi.createShare(id, snapshot) }}
      trigger={<WorkIconButton label={t('chat:sidebar.share')} data-work-share><Share2 size={16} aria-hidden /></WorkIconButton>}
      note={t(canSave ? 'share.textOnly' : 'share.noText')}
      canSave={canSave}
    />
  )
}
