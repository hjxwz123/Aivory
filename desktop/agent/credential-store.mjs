export class MemoryCredentialStore {
  #credentials = new Map()
  #writes = new Map()
  #changed

  constructor(changed = () => {}) {
    this.#changed = changed
  }

  async read(providerId, { signal } = {}) {
    signal?.throwIfAborted()
    return structuredClone(this.#credentials.get(providerId))
  }

  async list({ signal } = {}) {
    signal?.throwIfAborted()
    return [...this.#credentials].map(([providerId, { type }]) => ({ providerId, type }))
  }

  #serialize(providerId, signal, operation) {
    const write = (this.#writes.get(providerId) ?? Promise.resolve()).then(() => {
      signal?.throwIfAborted()
      return operation()
    })
    const settled = write.then(() => {}, () => {})
    this.#writes.set(providerId, settled)
    void settled.then(() => {
      if (this.#writes.get(providerId) === settled) this.#writes.delete(providerId)
    })
    return write
  }

  modify(providerId, update, { signal } = {}) {
    return this.#serialize(providerId, signal, async () => {
      const current = await this.read(providerId)
      const credential = await update(current)
      if (credential === undefined) return this.read(providerId)
      this.#credentials.set(providerId, structuredClone(credential))
      this.#changed(providerId, structuredClone(credential))
      return credential
    })
  }

  delete(providerId, { signal } = {}) {
    return this.#serialize(providerId, signal, () => {
      if (this.#credentials.delete(providerId)) this.#changed(providerId, null)
    })
  }

  restore(entries) {
    for (const { providerId, credential } of entries) {
      this.#credentials.set(providerId, structuredClone(credential))
    }
  }
}
