import { AppWindow, Bot, Brain, Image as ImageIcon, ListChecks } from '@/components/icons'
import type { WorkBuiltin, WorkToolCatalog } from '@/lib/work-tools'

export const WORK_TOOL_BUILTINS: { id: WorkBuiltin; icon: typeof AppWindow; title: string; body: string }[] = [
  { id: 'artifacts', icon: AppWindow, title: 'tools.builtinArtifacts', body: 'tools.builtinArtifactsBody' },
  { id: 'image_generation', icon: ImageIcon, title: 'tools.builtinImages', body: 'tools.builtinImagesBody' },
  { id: 'memory', icon: Brain, title: 'tools.builtinMemory', body: 'tools.builtinMemoryBody' },
  { id: 'subagent', icon: Bot, title: 'tools.builtinSubagent', body: 'tools.builtinSubagentBody' },
  { id: 'todo', icon: ListChecks, title: 'tools.builtinTodo', body: 'tools.builtinTodoBody' },
]

/** Server-backed tools follow the member's features; memory, subagents and the todo list run on this computer. */
export const workBuiltinAvailable = (catalog: WorkToolCatalog, id: WorkBuiltin) =>
  id === 'artifacts' || id === 'image_generation' ? catalog.features?.[id] === true : __AIVORY_DESKTOP_AGENT__
