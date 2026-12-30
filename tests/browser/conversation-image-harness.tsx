import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import i18n from '@/i18n'
import '@/styles/globals.css'
import 'katex/dist/katex.min.css'
import ChatThread from '@/pages/chat/ChatThread'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/toaster'
import { useAuth } from '@/store/auth'
import { useConversations } from '@/store/conversations'
import { useModels } from '@/store/models'
import type { Conversation, Message } from '@/types/chat'
import { complexTable } from '../frontend/fixtures/generative-table'
import { nestedComponents } from '../frontend/fixtures/generative-nesting'

const now = Date.now()
const message = (id: string, role: Message['role'], content: string): Message => ({ id, role, content, createdAt: now })
const gui = JSON.stringify({ version: 1, blocks: [
  { type: 'chart', kind: 'bar', labels: ['June', 'July'], series: [{ name: 'Requests', values: [120, 180] }] },
  { type: 'form', title: 'Trip details', fields: [{ type: 'text', id: 'destination', label: 'Destination', required: true }] },
] })
const interactiveDiagram = [
  '```aivory-html',
  '<div style="height:60px;background:#02dc7b">HTML panel</div>',
  '<canvas width="240" height="80"></canvas>',
  '<script>const ctx = document.querySelector("canvas").getContext("2d"); ctx.fillStyle = "#ef470d"; ctx.fillRect(0, 0, 240, 80)</script>',
  '```',
].join('\n')
const careerDiagram = `<box border padding={3} gap={3}>
  <text>科研岗位关系</text>
  <svg viewBox="0 0 340 460" width="100%" aria-label="Career path">
    <rect x="65" y="10" width="210" height="50" rx="8" fill="var(--color-bg-muted)" stroke="currentColor"/>
    <text x="170" y="40" text-anchor="middle" font-size="14">博士生 PhD Student</text>
    <path d="M170 60 V100 M164 94 L170 100 L176 94" stroke="currentColor" fill="none"/>
    <rect x="65" y="100" width="210" height="50" rx="8" fill="#2563eb"/>
    <text x="170" y="130" text-anchor="middle" font-size="14" fill="white">博士后 Postdoc</text>
    <path d="M170 150 V190 H85 V220 M170 190 H255 V220" stroke="currentColor" fill="none"/>
    <rect x="10" y="220" width="150" height="50" rx="8" fill="none" stroke="currentColor"/>
    <text x="85" y="250" font-size="14" text-anchor="middle">研究员</text>
    <rect x="180" y="220" width="150" height="50" rx="8" fill="none" stroke="currentColor"/>
    <text x="255" y="250" font-size="14" text-anchor="middle">助理教授</text>
    <path d="M255 270 V310" stroke="currentColor"/>
    <rect x="180" y="310" width="150" height="50" rx="8" fill="none" stroke="currentColor"/>
    <text x="255" y="340" font-size="14" text-anchor="middle">副教授</text>
    <path d="M255 360 V400" stroke="currentColor"/>
    <rect x="180" y="400" width="150" height="50" rx="8" fill="#2563eb"/>
    <text x="255" y="430" font-size="14" text-anchor="middle" fill="white">教授</text>
  </svg>
</box>`
const fixture: Conversation = {
  id: 'image-conversation', title: 'Aivory · 分享图片测试', createdAt: now, updatedAt: now, modelId: 'test-model', creatorId: 'test-user',
  messages: [
    message('first-user', 'user', '帮我比较这些方案，并保留数学和代码格式。'),
    message('first-assistant', 'assistant', '## Selected answer\n\nThe answer contains **bold text**, $x^2 + y^2$, and a table.\n\n| Option | Details |\n| --- | --- |\n| Browser | No installation required |\n| Desktop | macOS, Windows and Linux |\n\n```js\nconst example = "This is a deliberately long line that should wrap in the exported image rather than disappear beyond the right edge."\n```\n\n![Aivory icon](/icon-512.png)'),
    message('excluded-user', 'user', 'EXCLUDED PRIVATE MESSAGE'),
    message('excluded-assistant', 'assistant', 'EXCLUDED PRIVATE ANSWER'),
    message('visual-assistant', 'assistant', '```aivory-ui\n' + gui + '\n```\n\n' + complexTable + '\n\n' + nestedComponents),
  ],
}
useAuth.setState({ user: { id: 'test-user', role: 'admin', email: 'test@example.test', displayName: 'Test' } as never, status: 'authenticated' })
useModels.setState({ loaded: true, loading: false, loadedScope: null, loadedPolicyKey: 'personal', models: [{ id: 'test-model', label: 'Test model', kind: 'chat', enabled: true, capabilities: ['text'], tool_mode: 'none', param_controls: [] }] as never })
useConversations.setState({ accountId: 'test-user', conversations: [fixture], loadOne: async () => {}, loadInlineThreads: async () => {} })
Reflect.set(window, '__IMAGE_SHARE__', {
  setLanguage: (language: string) => i18n.changeLanguage(language),
  setTheme: (theme: string) => { document.documentElement.dataset.theme = theme; document.documentElement.classList.toggle('dark', theme === 'dark') },
  changeAccount: () => { useAuth.setState({ user: { id: 'other-user', role: 'admin' } as never }); useConversations.setState({ accountId: 'other-user', conversations: [] }) },
  addLongMessage: () => {
    const paragraphs = Array.from({ length: 600 }, (_, index) => `${index + 1}. A long paragraph for checking a complete single-image export without losing the end of the reply.`)
    const longAnswer = [...paragraphs, interactiveDiagram, '## 美国科研人员的职位体系', careerDiagram, 'FINAL PARAGRAPH'].join('\n\n')
    useConversations.setState({ conversations: [{ ...fixture, messages: [...fixture.messages, message('long-answer', 'assistant', longAnswer)] }] })
  },
  failNextCapture: () => {
    const original = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback) { HTMLCanvasElement.prototype.toBlob = original; callback(null) }
  },
})
window.addEventListener('aivory:conversation-export', () => {
  const root = document.querySelector<HTMLElement>('[data-image-export-root]')
  const career = root?.querySelector<SVGSVGElement>('.gui-markup-svg[aria-label="Career path"]')
  if (root && career) {
    const parent = root.getBoundingClientRect(), diagram = career.getBoundingClientRect()
    const panel = root.querySelector('[data-export-message="long-answer"] img')?.getBoundingClientRect()
    Reflect.set(window, '__LONG_EXPORT__', { height: Math.ceil(parent.height), top: diagram.top - parent.top, bottom: diagram.bottom - parent.top, panel: panel && { top: panel.top - parent.top, height: panel.height } })
  }
  const svg = root?.querySelector<SVGSVGElement>('.gui-markup-svg[aria-label="季度趋势"]')
  if (root && svg) {
    const parent = root.getBoundingClientRect(), drawing = svg.getBoundingClientRect()
    Reflect.set(window, '__SVG_EXPORT__', { x: drawing.x - parent.x, y: drawing.y - parent.y, width: drawing.width, height: drawing.height, rootWidth: parent.width })
  }
  const table = document.querySelector<HTMLTableElement>('.conversation-image-document .gui-markup-table > table')
  if (!table?.tHead) return
  Reflect.set(window, '__TABLE_EXPORT__', {
    tableWidth: table.getBoundingClientRect().width,
    parentWidth: table.parentElement!.getBoundingClientRect().width,
    nameWidth: table.tHead.rows[0].cells[0].getBoundingClientRect().width,
    scoreWidth: table.tHead.rows[1].cells[0].getBoundingClientRect().width,
    columnSpan: table.tBodies[0].rows[0].cells[0].colSpan,
    rowSpan: table.tBodies[0].rows[1].cells[1].rowSpan,
    total: table.tFoot?.textContent,
    columns: table.querySelectorAll('col').length,
    expanded: Array.from(table.querySelectorAll('col')).every(col => col.span === 1),
  })
})
new MutationObserver(records => {
  for (const record of records) for (const node of record.addedNodes) {
    if (node instanceof HTMLElement && node.hasAttribute('data-image-export-root')) Reflect.set(window, '__IMAGE_EXPORT_TEXT__', node.textContent)
  }
}).observe(document.body, { childList: true })
await i18n.changeLanguage('en')
createRoot(document.getElementById('root')!).render(<TooltipProvider><MemoryRouter initialEntries={['/chat/image-conversation']}><div style={{ height: '100dvh', display: 'flex', flexDirection: 'column' }}><Routes><Route path="/chat/:id" element={<ChatThread />} /></Routes></div><Toaster /></MemoryRouter></TooltipProvider>)
