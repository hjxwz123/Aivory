import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, Check, Sparkles } from '@/components/icons'
import { ImageMosaic } from './image-gallery'
import { ResilientImage } from './resilient-image'

export interface MarkupSuggestion { key: string; label: ReactNode; prompt: string }

/** Follow-up questions as quiet chips at the end of an answer. */
export function MarkupSuggestions({ items, disabled, onSend }: { items: MarkupSuggestion[]; disabled: boolean; onSend: (prompt: string) => void }) {
  const { t } = useTranslation('chat')
  if (!items.length) return null
  return (
    <div className="gui-markup-suggestions" role="group" aria-label={t('generative.suggestions')}>
      {items.map((item) => (
        <button key={item.key} type="button" className="gui-markup-suggestion" disabled={disabled} onClick={() => onSend(item.prompt)}>
          <span>{item.label}</span>
          <ArrowUpRight size={14} aria-hidden />
        </button>
      ))}
    </div>
  )
}

export interface MarkupCompareOption {
  key: string
  title: string
  subtitle?: string
  badge?: string
  value?: string
  unit?: string
  image?: string
  recommended: boolean
  body: ReactNode
}

/** Side-by-side options, with the recommended one called out. */
export function MarkupCompare({ options, label }: { options: MarkupCompareOption[]; label?: string }) {
  const { t } = useTranslation('chat')
  const [failed, setFailed] = useState<Record<string, true>>({})
  return (
    <div className="gui-markup-compare" role="list" aria-label={label || t('generative.compare')} data-count={Math.min(options.length, 4)}>
      {options.map((option) => (
        <article key={option.key} role="listitem" className="gui-markup-option" data-recommended={option.recommended ? '' : undefined}>
          {option.image && !failed[option.key] ? (
            <div className="gui-markup-option-media">
              <ResilientImage key={option.image} src={option.image} alt={option.title} onFailed={() => setFailed((current) => ({ ...current, [option.key]: true }))} />
            </div>
          ) : null}
          <header className="gui-markup-option-header">
            <div className="gui-markup-option-titles">
              <h3>{option.title}</h3>
              {option.subtitle ? <p>{option.subtitle}</p> : null}
            </div>
            {option.recommended ? (
              <span className="gui-markup-option-flag"><Sparkles size={12} aria-hidden />{option.badge || t('generative.recommended')}</span>
            ) : option.badge ? <span className="gui-markup-option-badge">{option.badge}</span> : null}
          </header>
          {option.value ? <p className="gui-markup-option-value">{option.value}{option.unit ? <span>{option.unit}</span> : null}</p> : null}
          {option.body ? <div className="gui-markup-option-body">{option.body}</div> : null}
        </article>
      ))}
    </div>
  )
}

export interface MarkupGalleryImage { src: string; alt: string; caption?: string; href?: string }

/** A mosaic of real images; any tile opens a viewer with captions and sources. */
export function MarkupGallery({ images, label }: { images: MarkupGalleryImage[]; label?: string }) {
  const { t } = useTranslation('chat')
  return (
    <ImageMosaic
      className="gui-markup-gallery"
      label={label || t('generative.gallery')}
      caption={label}
      emptyText={t('generative.imageFailed')}
      images={images.map((image) => ({ key: image.src, src: image.src, alt: image.alt, caption: image.caption, href: image.href }))}
    />
  )
}

export interface MarkupChecklistItem { key: string; label: ReactNode; checked: boolean }

/** A to-do list the reader can tick off locally, with progress. */
export function MarkupChecklist({ title, items }: { title?: string; items: MarkupChecklistItem[] }) {
  const { t } = useTranslation('chat')
  const [checked, setChecked] = useState<Record<string, boolean>>(() => Object.fromEntries(items.map((item) => [item.key, item.checked])))
  const done = items.filter((item) => checked[item.key] ?? item.checked).length
  return (
    <section className="gui-markup-checklist" aria-label={title || t('generative.checklist')}>
      <header>
        {title ? <h3>{title}</h3> : <span />}
        <span className="gui-markup-checklist-count">{t('generative.completed', { count: done, total: items.length })}</span>
      </header>
      <div className="gui-markup-checklist-bar" aria-hidden><span style={{ width: `${items.length ? done / items.length * 100 : 0}%` }} /></div>
      <ul>
        {items.map((item) => {
          const on = checked[item.key] ?? item.checked
          return (
            <li key={item.key}>
              <label data-checked={on ? '' : undefined}>
                <input type="checkbox" checked={on} onChange={(event) => setChecked((value) => ({ ...value, [item.key]: event.target.checked }))} />
                <span className="gui-markup-checkbox" aria-hidden>{on ? <Check size={12} /> : null}</span>
                <span className="gui-markup-checklist-label">{item.label}</span>
              </label>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
