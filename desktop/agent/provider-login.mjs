import { randomUUID } from 'node:crypto'

export class ProviderLoginController {
  #flow = null

  constructor(publish) { this.publish = publish }

  get active() {
    return this.#flow && ['running', 'waiting'].includes(this.#flow.view.status) ? this.#flow.view : null
  }

  start(providerId, method, login) {
    const active = this.active
    if (active?.providerId === providerId && active.method === method) return active
    if (active) throw Object.assign(new Error('A provider login is already in progress'), { code: 'login_busy' })

    const controller = new AbortController()
    const flow = { view: { id: randomUUID(), providerId, method, status: 'running' }, controller, answer: null }
    this.#flow = flow
    const update = (fields) => {
      flow.view = { ...flow.view, ...fields }
      this.publish(flow.view)
    }
    const interaction = {
      signal: controller.signal,
      notify: (event) => {
        if (controller.signal.aborted) return
        const authorization = event.type === 'auth_url' || event.type === 'device_code' ? event : flow.view.authorization
        update({ event, authorization })
      },
      prompt: ({ signal, ...prompt }) => {
        controller.signal.throwIfAborted()
        signal?.throwIfAborted()
        if (providerId === 'openai-codex' && method === 'oauth' && prompt.type === 'select'
          && prompt.options.some(({ id }) => id === 'browser') && prompt.options.some(({ id }) => id === 'device_code')) {
          return Promise.resolve('browser')
        }
        return new Promise((resolve, reject) => {
          const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
          const finish = () => {
            combined.removeEventListener('abort', abort)
            flow.answer = null
          }
          const abort = () => {
            finish()
            if (!controller.signal.aborted) update({ status: 'running', prompt: undefined })
            reject(combined.reason)
          }
          combined.addEventListener('abort', abort, { once: true })
          flow.answer = (value) => { finish(); resolve(value) }
          update({ status: 'waiting', prompt })
        })
      },
    }
    void Promise.resolve().then(() => login(interaction)).then(
      () => { if (!controller.signal.aborted) update({ status: 'done', prompt: undefined, authorization: undefined, event: undefined }) },
      () => { if (!controller.signal.aborted) update({ status: 'error', prompt: undefined, authorization: undefined, event: undefined }) },
    )
    return flow.view
  }

  respond(id, value) {
    const flow = this.#flow
    if (flow?.view.id !== id || !flow.answer || typeof value !== 'string' || !value.trim() || value.length > 8192) return false
    if (flow.view.prompt?.type === 'select' && !flow.view.prompt.options.some((option) => option.id === value)) return false
    flow.answer(value)
    flow.view = { ...flow.view, status: 'running', prompt: undefined }
    this.publish(flow.view)
    return true
  }

  cancel(id) {
    const flow = this.#flow
    if (this.active?.id !== id) return false
    flow.controller.abort()
    flow.view = { ...flow.view, status: 'cancelled', prompt: undefined, authorization: undefined, event: undefined }
    this.publish(flow.view)
    return true
  }

  close() {
    if (this.active) this.cancel(this.active.id)
  }
}
