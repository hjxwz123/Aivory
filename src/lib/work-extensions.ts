import { toast } from '@/hooks/use-toast'
import { AgentError, agentCall, type WorkExtension } from '@/lib/desktop-agent'

/**
 * Approves the files the user reviewed (the bridge refuses if they changed
 * since), or withdraws an approval. Failures are shown as a toast.
 */
export async function setExtensionTrust(item: WorkExtension, trusted: boolean, t: (key: string) => string): Promise<boolean> {
  try {
    if (trusted) await agentCall('extensions.trust', { path: item.path, hash: item.hash })
    else await agentCall('extensions.revoke', { path: item.path })
    return true
  } catch (error) {
    const code = error instanceof AgentError ? error.code : ''
    toast.error(code === 'extension_changed' ? t('extensions.changedSinceReview')
      : code === 'workspace_not_allowed' ? t('extensions.folderNotAllowed')
        : code === 'extension_not_found' ? t('extensions.gone') : t('extensions.trustFailed'))
    return false
  }
}

/** Window event: a package was installed, updated or removed, and may bring an extension to review. */
export const WORK_PACKAGES_CHANGED = 'aivory:work-packages-changed'
