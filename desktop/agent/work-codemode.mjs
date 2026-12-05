/**
 * Pi's `codemode` and `tool_search` tools in work mode.
 *
 * `codemode` runs a model-written script in a QuickJS sandbox whose only
 * capability is calling the task's other tools. Every call a script makes goes
 * through the same `tool_call` handlers as a direct call, so the task's
 * permission mode, approvals and guardrails apply to each of them. A script can
 * reach only tools that are active (declared in this mode) or that are meant to
 * be reached indirectly (MCP tools with `codemode` or `deferred` exposure).
 *
 * `tool_search` declares deferred tools for the next model call. The tools it
 * loads stay active on the branch unless the permission mode leaves them out.
 */

export const CODEMODE_TOOL = 'codemode'
export const TOOL_SEARCH_TOOL = 'tool_search'

/**
 * The extension factories for both tools, registered inactive. Scripts get no
 * `models` global: image generation goes through generate_image, which the
 * server meters, and classifiers would need provider keys of their own.
 */
export function codemodeFactories(sdk) {
  const factories = []
  if (typeof sdk?.createCodemodeExtension === 'function') factories.push(sdk.createCodemodeExtension({ mode: 'on', models: false }))
  if (typeof sdk?.createToolSearchExtension === 'function') factories.push(sdk.createToolSearchExtension())
  return factories
}

/**
 * The tools to declare to the model. `allowed` is what the permission mode
 * offers; of those, tools the model calls directly are always declared, while
 * tools meant to be found first (exposure `codemode` or `deferred`) only once
 * `tool_search` or the MCP extension has activated them. `tool_search` itself is
 * declared only while there is something to find.
 */
export function declaredTools(allTools, activeNames, allowed) {
  const exposure = new Map()
  for (const tool of allTools) exposure.set(tool.name, tool.exposure ?? 'direct')
  const active = new Set(activeNames)
  const findable = allTools.some((tool) => tool.exposure === 'codemode' || tool.exposure === 'deferred')
  const result = []
  for (const name of new Set(allowed)) {
    const kind = exposure.get(name)
    if (kind === undefined || kind === 'hidden') continue
    if (name === TOOL_SEARCH_TOOL) {
      if (findable) result.push(name)
    } else if (kind === 'direct' || kind === 'model-only' || active.has(name)) {
      result.push(name)
    }
  }
  return result
}

/** The first line of a script worth showing as its summary (not the options line or a comment). */
export function scriptSummary(code) {
  if (typeof code !== 'string') return ''
  for (const raw of code.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('//') || line.startsWith('/*') || line.startsWith('*')) continue
    return line
  }
  return ''
}
