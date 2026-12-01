import { useEffect, useRef, useState } from 'react'
import { copyText } from '@/lib/utils'
import { toast } from '@/hooks/use-toast'
import i18n from '@/i18n'

export function useCopy(timeoutMs = 1500): {
  copied: boolean
  copy: (text: string) => Promise<boolean>
} {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  async function copy(text: string) {
    const ok = await copyText(text)
    if (ok) {
      setCopied(true)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), timeoutMs)
    } else {
      // Every copy control swaps to a check mark on success; a failure would
      // otherwise look like nothing happened.
      toast.error(i18n.t('common:actions.copyFailed'))
    }
    return ok
  }

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  return { copied, copy }
}
