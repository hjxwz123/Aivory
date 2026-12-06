// Drawing home with an illustrated theme and a gallery served by the check's
// request interception (see run-draw-gallery.mjs).
localStorage.setItem('aivory.home-scene', new URLSearchParams(location.search).get('scene') || 'observatory')

const [{ createRoot }, { MemoryRouter }, { default: i18n }, { HomeLayout }, { TooltipProvider }] = await Promise.all([
  import('react-dom/client'),
  import('react-router-dom'),
  import('@/i18n'),
  import('@/components/chat/home-layout'),
  import('@/components/ui/tooltip'),
])
await import('@/styles/globals.css')
await i18n.changeLanguage(new URLSearchParams(location.search).get('locale') || 'zh')

createRoot(document.getElementById('root')!).render(
  <MemoryRouter initialEntries={['/?mode=draw']}>
    <TooltipProvider>
    <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh' }}>
      <HomeLayout variant="draw" composer={<div style={{ height: 120, borderRadius: 16, border: '1px solid var(--color-border)', background: 'var(--color-surface)' }} />} />
    </div>
    </TooltipProvider>
  </MemoryRouter>,
)
