// The `ctx.ui` that Pi extensions see in work mode. Pi's terminal UI is not
// here, so each call is mapped onto something the desktop app shows:
//
//   select / confirm / input / editor → a question card above the composer
//   notify                            → a toast
//   setStatus                         → a status chip under the composer
//   setWidget (lines of text)         → a small panel above the composer
//   setEditorText / pasteToEditor     → the composer's text
//
// Terminal-only features (custom components, footers, headers, key input,
// themes) have nothing to map to: they are ignored, and the first use in a task
// shows one notice saying an extension needs Pi's terminal UI.

const MAX_STATUS = 8
const MAX_STATUS_TEXT = 120
const MAX_WIDGETS = 4
const MAX_WIDGET_LINES = 12
const MAX_LINE = 240
const MAX_OPTIONS = 20
const MAX_TITLE = 1_000
const MAX_EDITOR_TEXT = 64_000

const clip = (value, max) => {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value)
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
// Terminal styling an extension may have applied (colors, cursor moves).
const plain = (text) => text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')

/** Theme helpers return their text unstyled: `theme.fg('accent', text)` → text. */
const PLAIN_THEME = new Proxy({}, {
  get: (_target, key) => (key === 'name' ? 'aivory' : (...args) => String(args.at(-1) ?? '')),
})

export function createExtensionUI({ questions, onChange, notify, setEditorText }) {
  const statuses = new Map()
  const widgets = new Map()
  const unsupported = new Set()

  const unsupportedOnce = (feature) => {
    if (unsupported.has(feature)) return
    unsupported.add(feature)
    notify({ level: 'warning', unsupported: feature, message: '' })
  }

  /** One question card; resolves with the answer, or null when dismissed, timed out or aborted. */
  const dialog = (question, opts) => {
    if (opts?.signal?.aborted) return Promise.resolve(null)
    const controller = new AbortController()
    const abort = () => controller.abort()
    opts?.signal?.addEventListener('abort', abort, { once: true })
    const timer = Number(opts?.timeout) > 0 ? setTimeout(abort, Number(opts.timeout)) : null
    return questions.ask([{ header: '', multiSelect: false, options: [], ...question, question: clip(question.question, MAX_TITLE) || '…' }], controller.signal, { source: 'extension' })
      .then((answers) => answers?.[0] ?? null)
      .finally(() => {
        clearTimeout(timer)
        opts?.signal?.removeEventListener('abort', abort)
      })
  }

  const context = {
    async select(title, options, opts) {
      const labels = [...new Set((Array.isArray(options) ? options : []).map((option) => clip(option, 120)).filter(Boolean))].slice(0, MAX_OPTIONS)
      if (!labels.length) return undefined
      const answer = await dialog({ kind: 'select', question: title, allowText: false, options: labels.map((label) => ({ label, description: '' })) }, opts)
      return answer?.selected[0]
    },
    async confirm(title, message, opts) {
      const answer = await dialog({
        kind: 'confirm', question: title, detail: clip(message, 2_000), allowText: false,
        options: [{ label: 'yes', description: '' }, { label: 'no', description: '' }],
      }, opts)
      return answer?.selected[0] === 'yes'
    },
    async input(title, placeholder, opts) {
      const answer = await dialog({ kind: 'input', question: title, placeholder: clip(placeholder, 200) }, opts)
      return answer ? answer.text : undefined
    },
    async editor(title, prefill) {
      const answer = await dialog({ kind: 'editor', question: title, prefill: clip(prefill, MAX_EDITOR_TEXT), maxText: MAX_EDITOR_TEXT })
      return answer ? answer.text : undefined
    },
    notify(message, type) {
      const text = clip(plain(String(message ?? '')), 1_000).trim()
      if (text) notify({ level: type === 'error' || type === 'warning' ? type : 'info', message: text })
    },
    setStatus(key, text) {
      const id = clip(key, 64)
      const value = text == null ? '' : clip(plain(String(text)).replace(/\s+/g, ' ').trim(), MAX_STATUS_TEXT)
      if (!value) statuses.delete(id)
      else if (statuses.has(id) || statuses.size < MAX_STATUS) statuses.set(id, value)
      onChange()
    },
    setWidget(key, content, options) {
      const id = clip(key, 64)
      if (content === undefined) {
        if (widgets.delete(id)) onChange()
        return
      }
      if (!Array.isArray(content)) {
        unsupportedOnce('widget')
        return
      }
      if (!widgets.has(id) && widgets.size >= MAX_WIDGETS) return
      widgets.set(id, {
        lines: content.slice(0, MAX_WIDGET_LINES).map((line) => clip(plain(String(line ?? '')), MAX_LINE)),
        placement: options?.placement === 'belowEditor' ? 'belowEditor' : 'aboveEditor',
      })
      onChange()
    },
    setEditorText(text) {
      setEditorText(clip(String(text ?? ''), 100_000))
    },
    pasteToEditor(text) {
      setEditorText(clip(String(text ?? ''), 100_000))
    },
    getEditorText: () => '',
    async custom() {
      unsupportedOnce('custom')
      return undefined
    },
    setFooter() { unsupportedOnce('custom') },
    setHeader() { unsupportedOnce('custom') },
    setEditorComponent() { unsupportedOnce('custom') },
    getEditorComponent: () => undefined,
    onTerminalInput: () => () => {},
    setTitle() {},
    setWorkingMessage() {},
    setWorkingVisible() {},
    setWorkingIndicator() {},
    setHiddenThinkingLabel() {},
    addAutocompleteProvider() {},
    get theme() { return PLAIN_THEME },
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: 'Themes are not available in Aivory work mode' }),
    getToolsExpanded: () => false,
    setToolsExpanded() {},
  }

  return {
    context,
    get state() {
      return {
        statuses: [...statuses].map(([key, text]) => ({ key, text })),
        widgets: [...widgets].map(([key, widget]) => ({ key, ...widget })),
      }
    },
    clear() {
      statuses.clear()
      widgets.clear()
    },
  }
}
