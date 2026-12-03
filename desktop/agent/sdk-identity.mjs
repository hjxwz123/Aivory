import { registerHooks } from 'node:module'

export const AIVORY_IDENTITY = {
  userAgent: { custom: 'Aivory-Work' },
  attribution: { name: 'Aivory', url: 'https://github.com/hjxwz123/Aivory' },
}

// SDK 1.7 hardcodes its application name and CLI documentation in the default
// prompt builder. Adapt that builder before it loads so its tool rules, project
// files and skills still go through the SDK's standard path.
export async function loadWorkSdk() {
  const sdk = '@earendil-works/pi-coding-agent'
  const entry = import.meta.resolve(sdk)
  const prompt = new URL('./core/system-prompt.js', entry).href
  const client = new URL('./core/client-identity.js', entry).href
  const preamble = 'You are a coding assistant running inside pi, a coding agent harness.'
  const hook = registerHooks({
    load(url, context, next) {
      const result = next(url, context)
      if (url === client) {
        return { ...result, source: `export function getClientIdentity() { return ${JSON.stringify(AIVORY_IDENTITY)} }` }
      }
      if (url !== prompt) return result
      const source = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString()
      const cliDocs = /        promptSections\.docs = `Pi documentation[\s\S]*?\x60;\n/
      if (!source.includes(preamble) || !cliDocs.test(source)) {
        throw new Error('Unrecognized coding-agent SDK prompt builder')
      }
      return {
        ...result,
        source: source.replace(preamble, 'You are a coding assistant running in Aivory Work Mode (Aivory 工作模式).').replace(cliDocs, ''),
      }
    },
  })
  try {
    return await import(sdk)
  } finally {
    hook.deregister()
  }
}
