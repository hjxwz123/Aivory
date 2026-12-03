const CUSTOM_APIS = new Set(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai', 'deepseek'])
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const DEFAULT_URLS = {
  'google-generative-ai': 'https://generativelanguage.googleapis.com/v1beta',
  deepseek: 'https://api.deepseek.com',
}

function savedModelOptions(model) {
  return {
    ...(Number.isInteger(model?.contextWindow) && model.contextWindow > 0 ? { contextWindow: model.contextWindow } : {}),
    ...(typeof model?.reasoning === 'boolean' ? { reasoning: model.reasoning } : {}),
    ...(Array.isArray(model?.thinkingLevels)
      ? { thinkingLevels: THINKING_LEVELS.filter((level) => model.thinkingLevels.includes(level)) } : {}),
  }
}

function modelOptions(api, model, runtime, baseUrl) {
  const id = model.id.toLowerCase()
  const deepseek = api === 'deepseek' || (api === 'openai-completions' &&
    (/(?:^|[/_-])deepseek(?:[/_-]|$)/.test(id) || new URL(baseUrl).hostname === 'api.deepseek.com'))
  const google = api === 'google-generative-ai'
  const anthropic = api === 'anthropic-messages'
  const provider = deepseek ? 'deepseek' : google ? 'google' : anthropic ? 'anthropic' : 'openai'
  const known = runtime.getModel(provider, model.id)
  const standard = { off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }
  let defaults = { low: 'low', medium: 'medium', high: 'high' }
  let supported = standard
  let compat = known?.api === api ? known.compat : undefined

  if (deepseek) {
    const v4 = /deepseek-(?:v4|flash|pro)(?:[-.]|$)/.test(id)
    compat = {
      thinkingFormat: 'deepseek',
      supportsReasoningEffort: v4,
      requiresReasoningContentOnAssistantMessages: true,
    }
    defaults = v4 ? { off: 'off', low: 'low', high: 'high', max: 'max' } : { off: 'off', high: 'high' }
    supported = defaults
  } else if (google) {
    supported = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' }
    if (/gemini-3-pro/.test(id)) supported = { low: 'low', high: 'high' }
    else if (/gemini-3\.1-flash-lite-image/.test(id)) supported = { minimal: 'minimal', high: 'high' }
    else if (/gemini-(?:3\.\d+-pro|3\.8-flash|[4-9])/.test(id)) {
      supported = { low: 'low', medium: 'medium', high: 'high' }
      if (/gemini-4-(?:neon|hydrogen)/.test(id)) supported.xhigh = 'xhigh'
    } else if (/gemini-2\.5-flash/.test(id)) {
      supported = { off: 'off', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' }
    }
    defaults = supported
  } else if (anthropic) {
    const adaptive = compat?.forceAdaptiveThinking ||
      /claude-(?:(?:opus|sonnet)-[45]-(?:[6-9]|\d{2})|\w+-5(?:-|$))/.test(id)
    if (adaptive) compat = { ...compat, forceAdaptiveThinking: true }
    supported = adaptive
      ? { off: 'off', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
      : { off: 'off', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' }
    defaults = adaptive ? { off: 'off', low: 'low', medium: 'medium', high: 'high', max: 'max' } : supported
  }

  const inferred = deepseek ? /deepseek-(?:reasoner|v4|flash|pro)/.test(id) || (api === 'deepseek' && !id.endsWith('deepseek-chat'))
    : google ? /gemini-(?:2\.5|[3-9]|flash.*latest)/.test(id)
      : anthropic ? /claude-(?:3-7|(?:opus|sonnet|haiku)-[45])/.test(id)
        : /(?:^|\/)o[134](?:-|$)|(?:^|\/)gpt-5(?:[.-]|$)/.test(id)
  const reasoning = model.thinkingLevels
    ? model.thinkingLevels.some((level) => level !== 'off')
    : model.reasoning ?? known?.reasoning ?? inferred

  const catalogMap = !deepseek && known?.reasoning && (known.api === api || provider === 'openai')
    ? Object.fromEntries(THINKING_LEVELS.map((level) => {
      const mapped = known.thinkingLevelMap?.[level]
      const value = mapped === undefined && level !== 'xhigh' && level !== 'max' ? supported[level] : mapped
      return [level, value]
    })) : null
  const levels = model.thinkingLevels
    ? Object.fromEntries(model.thinkingLevels.map((level) => [level, (catalogMap ?? supported)[level]]))
    : catalogMap ?? defaults
  if (reasoning && !THINKING_LEVELS.some((level) => level !== 'off' && typeof levels[level] === 'string')) {
    throw new Error(`No supported thinking level selected for ${model.id}`)
  }
  return {
    input: known?.input ?? (google || anthropic ? ['text', 'image'] : ['text']),
    contextWindow: model.contextWindow ?? known?.contextWindow ?? 128_000,
    maxTokens: known?.maxTokens ?? 8_192,
    reasoning,
    ...(reasoning ? { thinkingLevelMap: Object.fromEntries(THINKING_LEVELS.map((level) => [level, levels[level] ?? null])) } : {}),
    ...(compat ? { compat } : {}),
  }
}

module.exports = { CUSTOM_APIS, DEFAULT_URLS, THINKING_LEVELS, modelOptions, savedModelOptions }
