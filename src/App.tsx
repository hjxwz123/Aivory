import { RecordingDialog } from '@/components/chat/recording-dialog'
import { lazy, Suspense, useEffect, useMemo, useRef } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useOpenSettings } from '@/hooks/use-open-settings'
import { useAppViewport } from '@/hooks/use-app-viewport'
import { DesktopHomeGate } from '@/components/work/home-gate'
import { OpenWorkFolder } from '@/components/work/open-work-folder'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/toaster'
import { NetworkStatusBanner } from '@/components/network-status-banner'
import { CommandMenu } from '@/components/command-menu/command-menu'
import { WelcomeCard } from '@/components/welcome/welcome-card'
import { SetPasswordGate } from '@/components/welcome/set-password-gate'
import { AuthGate } from '@/components/auth/auth-gate'
import { useSiteStatus } from '@/store/site-status'
import { useAuth } from '@/store/auth'
import { useAccent } from '@/store/accent'
import { useTheme } from '@/store/theme'
import { SceneAppearanceContext } from '@/contexts/scene-appearance'
import SettingsDialog from '@/pages/settings/SettingsLayout'
import { useCommandMenu } from '@/hooks/use-command-menu'
import { useHotkeys } from '@/hooks/use-hotkeys'
import { resetComposerForNewConversation } from '@/store/composer-prefs'
import { useUI } from '@/store/ui'
import { useSettingsModal } from '@/store/settings-modal'
import { initAppUpdate, maybeApplyUpdate } from '@/lib/app-update'
import { initRealtime, setRealtimeEnabled } from '@/lib/realtime'
import { isChatShellPath, isWorkPath } from '@/lib/app-paths'
import { RouteErrorBoundary } from '@/components/ui/route-error-boundary'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { DomainDataDialog } from '@/components/domain/domain-data-dialog'
import { NotificationCenter } from '@/components/notifications/notification-center'
import { startReplyNotifications } from '@/lib/reply-notifications'
import { chatConversationIdFromPath, setViewingConversation, startConversationUnreadTracker } from '@/lib/conversation-activity'
import { isLocalDesktop } from '@/lib/desktop'

const Landing = lazy(() => import('@/pages/Landing'))
const ChatLayout = lazy(() => import('@/pages/chat/ChatLayout'))
const ChatRoute = lazy(() => import('@/pages/chat/ChatRoute'))
// Desktop work mode; the literal flag removes this chunk from the web build.
const WorkRoute = __AIVORY_DESKTOP_AGENT__ ? lazy(() => import('@/pages/work/WorkRoute')) : null
const WorkToolsRoute = __AIVORY_DESKTOP_AGENT__ ? lazy(() => import('@/pages/work/WorkToolsRoute')) : null
// Web work mode: tasks of the account's desktop devices (display and relayed text only).
const RemoteWorkRoute = __AIVORY_DESKTOP_AGENT__ ? null : lazy(() => import('@/pages/work/RemoteWorkRoute'))
const ProjectsList = lazy(() => import('@/pages/projects/ProjectsList'))
const ProjectDetail = lazy(() => import('@/pages/projects/ProjectDetail'))
const KnowledgeBasesList = lazy(() => import('@/pages/kb/KnowledgeBasesList'))
const KnowledgeBaseDetail = lazy(() => import('@/pages/kb/KnowledgeBaseDetail'))
const AccountSuspended = lazy(() => import('@/pages/auth/AccountSuspended'))
const AuthLayout = lazy(() => import('@/pages/auth/AuthLayout'))
const DesktopAuthorize = lazy(() => import('@/pages/auth/DesktopAuthorize'))
const Login = lazy(() => import('@/pages/auth/Login'))
const Register = lazy(() => import('@/pages/auth/Register'))
const Setup = lazy(() => import('@/pages/auth/Setup'))
const ForgotPassword = lazy(() => import('@/pages/auth/ForgotPassword'))
const ResetPassword = lazy(() => import('@/pages/auth/ResetPassword'))
const Privacy = lazy(() => import('@/pages/legal/Privacy'))
const Terms = lazy(() => import('@/pages/legal/Terms'))
const Subscription = lazy(() => import('@/pages/subscription/Subscription'))
const PersonalUsage = lazy(() => import('@/pages/usage/PersonalUsage'))
const AiPPT = lazy(() => import('@/pages/ppt/AiPPT'))
const SharedConversation = lazy(() => import('@/pages/share/SharedConversation'))
const JoinWorkspace = lazy(() => import('@/pages/workspace/JoinWorkspace'))
const AdminLayout = lazy(() => import('@/pages/admin/AdminLayout'))
const AdminOverview = lazy(() => import('@/pages/admin/AdminOverview'))
const AdminChannels = lazy(() => import('@/pages/admin/AdminChannels'))
const AdminModels = lazy(() => import('@/pages/admin/AdminModels'))
const AdminModelEdit = lazy(() => import('@/pages/admin/AdminModelEdit'))
const AdminModelTags = lazy(() => import('@/pages/admin/AdminModelTags'))
const AdminSkills = lazy(() => import('@/pages/admin/AdminSkills'))
const AdminImageStyles = lazy(() => import('@/pages/admin/AdminImageStyles'))
const AdminUsers = lazy(() => import('@/pages/admin/AdminUsers'))
const AdminUserGroups = lazy(() => import('@/pages/admin/AdminUserGroups'))
const AdminDomains = lazy(() => import('@/pages/admin/AdminDomains'))
const AdminWorkspaces = lazy(() => import('@/pages/admin/AdminWorkspaces'))
const AdminUserConversations = lazy(() => import('@/pages/admin/AdminUserConversations'))
const AdminUserConversation = lazy(() => import('@/pages/admin/AdminUserConversation'))
const AdminUserLibrary = lazy(() => import('@/pages/admin/AdminUserLibrary'))
const AdminUserMemories = lazy(() => import('@/pages/admin/AdminUserMemories'))
const AdminUserLoginHistory = lazy(() => import('@/pages/admin/AdminUserLoginHistory'))
const AdminCallLogs = lazy(() => import('@/pages/admin/AdminCallLogs'))
const AdminAuditLogs = lazy(() => import('@/pages/admin/AdminAuditLogs'))
const AdminToolLogs = lazy(() => import('@/pages/admin/AdminToolLogs'))
const AdminAnalytics = lazy(() => import('@/pages/admin/AdminAnalytics'))
const AdminModelPolicy = lazy(() => import('@/pages/admin/AdminModelPolicy'))
const AdminContextMemory = lazy(() => import('@/pages/admin/AdminContextMemory'))
const AdminRegistration = lazy(() => import('@/pages/admin/AdminRegistration'))
const AdminSystemEmail = lazy(() => import('@/pages/admin/AdminSystemEmail'))
const AdminSystemLegal = lazy(() => import('@/pages/admin/AdminSystemLegal'))
const AdminSiteSettings = lazy(() => import('@/pages/admin/AdminSiteSettings'))
const AdminSystemLogging = lazy(() => import('@/pages/admin/AdminSystemLogging'))
const AdminDesktop = lazy(() => import('@/pages/admin/AdminDesktop'))
const AdminSystemStorage = lazy(() => import('@/pages/admin/AdminSystemStorage'))
const AdminCreditSettings = lazy(() => import('@/pages/admin/AdminCreditSettings'))
const AdminAiPPT = lazy(() => import('@/pages/admin/AdminAiPPT'))
const AdminBackup = lazy(() => import('@/pages/admin/AdminBackup'))
const AdminSystemPrompts = lazy(() => import('@/pages/admin/AdminSystemPrompts'))
const AdminModeration = lazy(() => import('@/pages/admin/AdminModeration'))
const AdminDocuments = lazy(() => import('@/pages/admin/AdminDocuments'))
const AdminFiles = lazy(() => import('@/pages/admin/AdminFiles'))
const AdminHTMLPreviews = lazy(() => import('@/pages/admin/AdminHTMLPreviews'))
const AdminConversationShares = lazy(() => import('@/pages/admin/AdminConversationShares'))
const AdminResources = lazy(() => import('@/pages/admin/AdminResources'))
const AdminFeedback = lazy(() => import('@/pages/admin/AdminFeedback'))
const UserFiles = lazy(() => import('@/pages/files/UserFiles'))
const SkillsPrompts = lazy(() => import('@/pages/library/SkillsPrompts'))
const AdminTools = lazy(() => import('@/pages/admin/AdminTools'))
const AdminMCP = lazy(() => import('@/pages/admin/AdminMCP'))
const AdminWorkModels = lazy(() => import('@/pages/admin/AdminWorkModels'))
const AdminAudio = lazy(() => import('@/pages/admin/AdminAudio'))
const AdminOAuth = lazy(() => import('@/pages/admin/AdminOAuth'))
const AdminRedeemCodes = lazy(() => import('@/pages/admin/AdminRedeemCodes'))
const AdminPrompts = lazy(() => import('@/pages/admin/AdminPrompts'))
const AdminPaymentChannels = lazy(() => import('@/pages/admin/AdminPaymentChannels'))
const AdminPaymentMethods = lazy(() => import('@/pages/admin/AdminPaymentMethods'))
const AdminPaymentOrders = lazy(() => import('@/pages/admin/AdminPaymentOrders'))
const NotFound = lazy(() => import('@/pages/NotFound'))

function GlobalShortcuts() {
  const toggle = useCommandMenu((s) => s.toggle)
  const setOpen = useCommandMenu((s) => s.setOpen)
  const navigate = useNavigate()
  const openSettings = useOpenSettings()

  useHotkeys([
    // Local use mounts no command menu.
    { combo: 'mod+k', whenInputFocused: true, handler: () => { if (!isLocalDesktop()) toggle() } },
    { combo: 'mod+,', whenInputFocused: false, handler: () => openSettings('account') },
    {
      combo: 'mod+shift+o',
      // This is a navigation shortcut, not text editing; it should work even
      // when the composer currently owns focus.
      whenInputFocused: true,
      handler: () => {
        // In work mode the same shortcut starts a new task.
        if (isWorkPath(window.location.pathname)) {
          navigate('/work')
          return
        }
        resetComposerForNewConversation()
        navigate('/')
      },
    },
    {
      combo: 'mod+/',
      whenInputFocused: false,
      handler: () => openSettings('shortcuts'),
    },
    {
      combo: 'escape',
      whenInputFocused: true,
      handler: () => setOpen(false),
      preventDefault: false,
    },
  ])

  return null
}

function ScrollToTop() {
  const { pathname } = useLocation()
  useEffect(() => {
    window.scrollTo(0, 0)
    document.querySelectorAll<HTMLElement>('[data-page-scroll]').forEach((pane) => pane.scrollTo(0, 0))
  }, [pathname])
  return null
}

// Mobile: any navigation dismisses the sidebar drawer. Individual links inside
// the drawer already close it on tap for instant feedback, but plenty of
// navigations bypass those handlers (user-menu items, the archived dialog, the
// command menu, workspace switches) — this catches them all, and also resets a
// stale open flag when returning from layouts without the drawer (e.g. /admin).
function CloseNavOnNavigate() {
  const { pathname, search } = useLocation()
  const setNavOpen = useUI((s) => s.setNavOpen)
  useEffect(() => {
    setNavOpen(false)
  }, [pathname, search, setNavOpen])
  return null
}

// The settings dialog is pure UI state, so a route change underneath (browser
// Back, sign-out redirects, command-menu navigation) must dismiss it or it
// would float over the new page. Lives HERE — outside AuthGate — because the
// sign-out flow remounts the AuthGate subtree, which would wipe a ref kept
// inside the dialog; App never remounts, so the previous-path ref survives.
// The /settings deep-link redirect is exempt: that navigation is the one that
// OPENS the dialog (SettingsRedirect below).
function CloseSettingsOnNavigate() {
  const { pathname } = useLocation()
  const prevPathRef = useRef(pathname)
  useEffect(() => {
    const prev = prevPathRef.current
    prevPathRef.current = pathname
    if (prev !== pathname && !prev.startsWith('/settings')) {
      useSettingsModal.getState().close()
    }
  }, [pathname])
  return null
}

// Settings is a pure-state dialog (§设置-去路由化) — this route shim keeps the
// old /settings/:tab URLs working: the OAuth identity-link callback redirects
// to /settings/account?linked=…, and older bookmarks/deep links still point
// here. It opens the dialog on the requested tab and replaces the URL with
// /chat, carrying the query string so the account tab's ?linked toast fires.
function SettingsRedirect() {
  const { tab } = useParams<{ tab?: string }>()
  const { search } = useLocation()
  const navigate = useNavigate()
  const openSettings = useOpenSettings()
  useEffect(() => {
    openSettings(tab)
    navigate({ pathname: '/chat', search }, { replace: true })
  }, [tab, search, navigate, openSettings])
  return <PanelFallback scope="screen" />
}

export default function App() {
  const scene = useAccent(state => state.scene)
  const dark = useTheme(state => state.resolved === 'dark')
  const appearance = useMemo(() => ({ scene, dark }), [scene, dark])
  return (
    <SceneAppearanceContext.Provider value={appearance}>
      {isLocalDesktop() ? <LocalAppContent /> : <AppContent />}
    </SceneAppearanceContext.Provider>
  )
}

/**
 * Local use (desktop, no server): work mode is the whole app. There is no
 * sign-in, chat, admin, realtime stream or device sync; every other address
 * lands on the work home.
 */
function LocalAppContent() {
  useAppViewport()
  const location = useLocation()
  return (
    <TooltipProvider delayDuration={280} skipDelayDuration={120}>
      <NetworkStatusBanner />
      <ScrollToTop />
      <CloseNavOnNavigate />
      <CloseSettingsOnNavigate />
      {__AIVORY_DESKTOP_AGENT__ && <OpenWorkFolder local />}
      <GlobalShortcuts />
      <RouteErrorBoundary resetKey={location.pathname}>
        <Suspense fallback={<PanelFallback scope="screen" />}>
          <Routes>
            {WorkRoute ? (
              <Route path="/work" element={<ChatLayout />}>
                <Route index element={<WorkRoute />} />
                {WorkToolsRoute && <Route path="tools" element={<WorkToolsRoute />} />}
                <Route path=":sessionId" element={<WorkRoute />} />
              </Route>
            ) : null}
            <Route path="*" element={<Navigate to="/work" replace />} />
          </Routes>
        </Suspense>
      </RouteErrorBoundary>
      <SettingsDialog />
      <Toaster />
    </TooltipProvider>
  )
}

function AppContent() {
  useAppViewport()
  const siteClosed = useSiteStatus((s) => s.closed)
  const siteLoaded = useSiteStatus((s) => s.loaded)
  const isAdmin = useAuth((s) => s.user?.role === 'admin')
  const navigate = useNavigate()
  useEffect(() => startReplyNotifications(navigate), [navigate])
  const location = useLocation()
  // Sidebar unread dots: a reply that finishes while its conversation is not on screen.
  useEffect(() => startConversationUnreadTracker(), [])
  useEffect(() => setViewingConversation(chatConversationIdFromPath(location.pathname)), [location.pathname])
  // §23: realtime notify stream (multi-device sync) + version detection.
  // Both are idempotent singletons; the realtime loop follows the
  // auth store on its own (connects after login, stops on logout).
  useEffect(() => {
    initRealtime()
    initAppUpdate()
  }, [])
  // Desktop: this install appears on the web's device list and mirrors its work sessions.
  useEffect(() => {
    if (!__AIVORY_DESKTOP_AGENT__ || !window.aivoryDesktop?.agent) return
    void import('@/lib/device-sync').then((sync) => sync.startDeviceSync()).catch(() => {})
    // Relays the server-backed work features.
    void import('@/lib/work-tools').then((tools) => tools.startWorkTools()).catch(() => {})
  }, [])
  useEffect(() => {
    // The web's work page shows device sessions, which update over the same stream.
    const remoteWork = !__AIVORY_DESKTOP_AGENT__ && isWorkPath(location.pathname)
    setRealtimeEnabled(siteLoaded && (!siteClosed || isAdmin) && (isChatShellPath(location.pathname) || remoteWork))
  }, [location.pathname, siteClosed, siteLoaded, isAdmin])
  // A visible route navigation can apply a pending upgrade once reload guards
  // allow it. App/tab switching only detects updates and preserves this page. The
  // settings dialog no longer navigates (pure UI state), so every pathname
  // change here is a real page swap the user already perceives as a jump.
  useEffect(() => {
    maybeApplyUpdate('navigation')
  }, [location.pathname])

  return (
    <TooltipProvider delayDuration={280} skipDelayDuration={120}>
      <NetworkStatusBanner />
      <ScrollToTop />
      <CloseNavOnNavigate />
      <CloseSettingsOnNavigate />
      <AuthGate>
        {__AIVORY_DESKTOP_AGENT__ && <OpenWorkFolder />}
        <GlobalShortcuts />
        <DomainDataDialog />
        <NotificationCenter />
        <RouteErrorBoundary resetKey={location.pathname}>
        <Suspense fallback={<PanelFallback scope="screen" />}>
          <Routes>
            <Route path="/welcome" element={<Landing />} />
            <Route path="/share/:token" element={<SharedConversation />} />
            <Route path="/workspace/join/:token" element={<JoinWorkspace />} />
            <Route path="/" element={<ChatLayout />}>
              <Route index element={__AIVORY_DESKTOP_AGENT__ ? <DesktopHomeGate><ChatRoute page="home" /></DesktopHomeGate> : <ChatRoute page="home" />} />
              <Route path="private-chat" element={<ChatRoute page="private" />} />
              <Route path="chat/:id" element={<ChatRoute page="thread" />} />
            </Route>
            <Route path="/chat" element={<ChatLayout />}>
              <Route index element={<ChatRoute page="home" />} />
              <Route path=":id" element={<ChatRoute page="thread" />} />
            </Route>
            {WorkRoute ? (
              <Route path="/work" element={<ChatLayout />}>
                <Route index element={<WorkRoute />} />
                {WorkToolsRoute && <Route path="tools" element={<WorkToolsRoute />} />}
                <Route path=":sessionId" element={<WorkRoute />} />
              </Route>
            ) : null}
            {RemoteWorkRoute ? (
              <Route path="/work" element={<ChatLayout />}>
                <Route index element={<RemoteWorkRoute />} />
                <Route path=":deviceId" element={<RemoteWorkRoute />} />
                <Route path=":deviceId/:sessionId" element={<RemoteWorkRoute />} />
              </Route>
            ) : null}
            <Route path="/projects" element={<ChatLayout />}>
              <Route index element={<ProjectsList />} />
              <Route path=":id" element={<ProjectDetail />} />
            </Route>
            <Route path="/files" element={<ChatLayout />}>
              <Route index element={<UserFiles />} />
            </Route>
            {/* § AI PPT: the Docmee iframe workbench (per-deck credit billing). */}
            <Route path="/ppt" element={<ChatLayout />}>
              <Route index element={<AiPPT />} />
            </Route>
            <Route path="/skills" element={<ChatLayout />}>
              <Route index element={<SkillsPrompts />} />
            </Route>
            <Route path="/kb" element={<ChatLayout />}>
              <Route index element={<KnowledgeBasesList />} />
              <Route path=":id" element={<KnowledgeBaseDetail />} />
            </Route>
            <Route path="/subscription" element={<ChatLayout />}>
              <Route index element={<Subscription />} />
            </Route>
            <Route path="/usage" element={<ChatLayout />}>
              <Route index element={<PersonalUsage />} />
            </Route>
            <Route element={<AuthLayout />}>
              <Route path="/desktop/authorize" element={<DesktopAuthorize />} />
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route path="/setup" element={<Setup />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password" element={<ResetPassword />} />
            </Route>
            <Route path="/account-suspended" element={<AccountSuspended />} />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/terms" element={<Terms />} />
            {/* Settings is a dialog, not a page — these only catch old
                /settings/:tab links and the OAuth ?linked callback, opening
                the dialog and replacing the URL (see SettingsRedirect). */}
            <Route path="/settings" element={<SettingsRedirect />} />
            <Route path="/settings/:tab" element={<SettingsRedirect />} />
            <Route path="/admin" element={<AdminLayout />}>
              <Route index element={<Navigate to="overview" replace />} />
              <Route path="overview" element={<AdminOverview />} />
              <Route path="channels" element={<AdminChannels />} />
              <Route path="models" element={<AdminModels />} />
              <Route path="models/:id" element={<AdminModelEdit />} />
              <Route path="model-tags" element={<AdminModelTags />} />
              <Route path="skills" element={<AdminSkills />} />
              <Route path="prompts" element={<AdminPrompts />} />
              <Route path="image-styles" element={<AdminImageStyles />} />
              <Route path="users" element={<AdminUsers />} />
              <Route path="user-groups" element={<AdminUserGroups />} />
              <Route path="workspaces" element={<AdminWorkspaces />} />
              <Route path="domains" element={<AdminDomains />} />
              <Route path="redeem-codes" element={<AdminRedeemCodes />} />
              <Route path="users/:id/conversations" element={<AdminUserConversations />} />
              <Route path="users/:id/library" element={<AdminUserLibrary />} />
              <Route path="users/:id/memories" element={<AdminUserMemories />} />
              <Route path="users/:id/login-history" element={<AdminUserLoginHistory />} />
              <Route path="users/:id/conversations/:cid" element={<AdminUserConversation />} />
              <Route path="usage" element={<Navigate to="/admin/logs/usage" replace />} />
              <Route path="logs/usage" element={<AdminCallLogs />} />
              <Route path="logs/audit" element={<AdminAuditLogs />} />
              <Route path="logs/tools" element={<AdminToolLogs />} />
              {/* Work calls moved into Call logs behind the mode switch. */}
              <Route path="logs/work" element={<Navigate to="/admin/logs/usage?mode=work" replace />} />
              <Route path="analytics" element={<AdminAnalytics />} />
              <Route path="documents" element={<AdminDocuments />} />
              <Route path="resources" element={<AdminResources />} />
              <Route path="files" element={<AdminFiles />} />
              <Route path="html-previews" element={<AdminHTMLPreviews />} />
              <Route path="conversation-shares" element={<AdminConversationShares />} />
              <Route path="feedback" element={<AdminFeedback />} />
              <Route path="tools" element={<AdminTools />} />
              <Route path="mcp" element={<AdminMCP />} />
              <Route path="work-models" element={<AdminWorkModels />} />
              <Route path="audio" element={<AdminAudio />} />
              <Route path="ai-ppt" element={<AdminAiPPT />} />
              <Route path="oauth" element={<AdminOAuth />} />
              <Route path="moderation" element={<AdminModeration />} />
              <Route path="settings/system-prompts" element={<AdminSystemPrompts />} />
              <Route path="announcement" element={<AdminSiteSettings />} />
              <Route path="notifications" element={<Navigate to="/admin/announcement" replace />} />
              <Route path="settings/site" element={<Navigate to="/admin/announcement" replace />} />
              <Route path="settings" element={<Navigate to="/admin/settings/model-policy" replace />} />
              <Route path="settings/model-policy" element={<AdminModelPolicy />} />
              <Route path="settings/context-memory" element={<AdminContextMemory />} />
              <Route path="settings/registration" element={<AdminRegistration />} />
              <Route path="settings/email" element={<AdminSystemEmail />} />
              <Route path="settings/legal" element={<AdminSystemLegal />} />
              <Route path="settings/logging" element={<AdminSystemLogging />} />
              <Route path="settings/desktop" element={<AdminDesktop />} />
              <Route path="storage" element={<AdminSystemStorage />} />
              <Route path="credits" element={<AdminCreditSettings />} />
              <Route path="backup" element={<AdminBackup />} />
              <Route path="payment-channels" element={<AdminPaymentChannels />} />
              <Route path="payment-methods" element={<AdminPaymentMethods />} />
              <Route path="payment-orders" element={<AdminPaymentOrders />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
        </RouteErrorBoundary>
        {/* Portaled dialog floating above whatever the Routes rendered; renders
            nothing while closed (tab chunks stay unloaded until first open). */}
        <SettingsDialog />
        <CommandMenu />
        <SetPasswordGate />
        <WelcomeCard />
        <RecordingDialog />
        <Toaster />
      </AuthGate>
    </TooltipProvider>
  )
}
