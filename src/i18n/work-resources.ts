import i18n from '@/i18n'
import en from './locales/en/work.json'
import zh from './locales/zh/work.json'
import zhHant from './locales/zh-Hant/work.json'
import ja from './locales/ja/work.json'
import fr from './locales/fr/work.json'

// Work mode strings ship only with the desktop work-mode chunks.
const resources = { en, zh, 'zh-Hant': zhHant, ja, fr } as const

for (const [language, messages] of Object.entries(resources)) {
  i18n.addResourceBundle(language, 'work', messages, true, true)
}
