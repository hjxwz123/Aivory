/**
 * App icon set: MingCute (core regular), exposed under the names the code
 * already used so call sites read naturally. Import icons from here, never
 * from an icon package directly, so the whole app keeps one visual language.
 *
 * Admin-configurable icons (tools, MCP servers, skills, payment methods) are
 * stored by Lucide name; see src/lib/lucide-icons.ts, which renders mapped
 * names through ICON_BY_LUCIDE_NAME (./by-lucide-name.ts).
 */
import { forwardRef, type ForwardRefExoticComponent, type RefAttributes } from 'react'
import type { IconProps as MingcuteIconProps } from '@mingcute/react'

import McAlert from '@mingcute/react/core-regular/alert'
import McAnnouncement from '@mingcute/react/core-regular/announcement'
import McAppWindow from '@mingcute/react/core-regular/app-window'
import McArchive from '@mingcute/react/core-regular/archive'
import McArchiveRestore from '@mingcute/react/core-regular/archive-restore'
import McArrowDown from '@mingcute/react/core-regular/arrow-down'
import McArrowLeft from '@mingcute/react/core-regular/arrow-left'
import McArrowRight from '@mingcute/react/core-regular/arrow-right'
import McArrowRightDown from '@mingcute/react/core-regular/arrow-right-down'
import McArrowRightUp from '@mingcute/react/core-regular/arrow-right-up'
import McArrowUp from '@mingcute/react/core-regular/arrow-up'
import McArrowsRight from '@mingcute/react/core-regular/arrows-right'
import McAttachment from '@mingcute/react/core-regular/attachment'
import McAudioWaveform from '@mingcute/react/core-regular/audio-waveform'
import McAzSortAscendingLetters from '@mingcute/react/core-regular/az-sort-ascending-letters'
import McBack2 from '@mingcute/react/core-regular/back-2'
import McBan from '@mingcute/react/core-regular/ban'
import McBankCard from '@mingcute/react/core-regular/bank-card'
import McBill from '@mingcute/react/core-regular/bill'
import McBook6 from '@mingcute/react/core-regular/book-6'
import McBookText from '@mingcute/react/core-regular/book-text'
import McBox from '@mingcute/react/core-regular/box'
import McBrain from '@mingcute/react/core-regular/brain'
import McCommand from '@mingcute/react/core-regular/command'
import McPlugin from '@mingcute/react/core-regular/plugin'
import McRobot from '@mingcute/react/core-regular/robot'
import McBriefcase from '@mingcute/react/core-regular/briefcase'
import McBrush from '@mingcute/react/core-regular/brush'
import McBug from '@mingcute/react/core-regular/bug'
import McBuilding2 from '@mingcute/react/core-regular/building-2'
import McBulb from '@mingcute/react/core-regular/bulb'
import McCable from '@mingcute/react/core-regular/cable'
import McCalendarCheck2 from '@mingcute/react/core-regular/calendar-check-2'
import McCamera from '@mingcute/react/core-regular/camera'
import McCellphone from '@mingcute/react/core-regular/cellphone'
import McChartBar from '@mingcute/react/core-regular/chart-bar'
import McChartLine from '@mingcute/react/core-regular/chart-line'
import McChartNetwork from '@mingcute/react/core-regular/chart-network'
import McChartNoAxesColumnIncreasing from '@mingcute/react/core-regular/chart-no-axes-column-increasing'
import McChartNoAxesCombined from '@mingcute/react/core-regular/chart-no-axes-combined'
import McCheck from '@mingcute/react/core-regular/check'
import McCheckCircle from '@mingcute/react/core-regular/check-circle'
import McChecks from '@mingcute/react/core-regular/checks'
import McChip from '@mingcute/react/core-regular/chip'
import McCircleDotDashed from '@mingcute/react/core-regular/circle-dot-dashed'
import McClockwise from '@mingcute/react/core-regular/clockwise'
import McClose from '@mingcute/react/core-regular/close'
import McCloseCircle from '@mingcute/react/core-regular/close-circle'
import McCloud from '@mingcute/react/core-regular/cloud'
import McCode from '@mingcute/react/core-regular/code'
import McCoin from '@mingcute/react/core-regular/coin'
import McCompass from '@mingcute/react/core-regular/compass'
import McCopy2 from '@mingcute/react/core-regular/copy-2'
import McCornerDownLeft from '@mingcute/react/core-regular/corner-down-left'
import McCurrencyDollar from '@mingcute/react/core-regular/currency-dollar'
import McDashboard from '@mingcute/react/core-regular/dashboard'
import McDelete2 from '@mingcute/react/core-regular/delete-2'
import McDocument from '@mingcute/react/core-regular/document'
import McDocuments from '@mingcute/react/core-regular/documents'
import McDots from '@mingcute/react/core-regular/dots'
import McDotsHorizontal from '@mingcute/react/core-regular/dots-horizontal'
import McDown from '@mingcute/react/core-regular/down'
import McDownload2 from '@mingcute/react/core-regular/download-2'
import McEarth from '@mingcute/react/core-regular/earth'
import McEdit2 from '@mingcute/react/core-regular/edit-2'
import McEdit4 from '@mingcute/react/core-regular/edit-4'
import McEnterDoor from '@mingcute/react/core-regular/enter-door'
import McEraser from '@mingcute/react/core-regular/eraser'
import McExit from '@mingcute/react/core-regular/exit'
import McExternalLink from '@mingcute/react/core-regular/external-link'
import McEye from '@mingcute/react/core-regular/eye'
import McEyeOff from '@mingcute/react/core-regular/eye-off'
import McFile from '@mingcute/react/core-regular/file'
import McFileClock from '@mingcute/react/core-regular/file-clock'
import McFileCode from '@mingcute/react/core-regular/file-code'
import McFileDownload from '@mingcute/react/core-regular/file-download'
import McFileImage from '@mingcute/react/core-regular/file-image'
import McFileSearch from '@mingcute/react/core-regular/file-search'
import McFileSpreadsheet from '@mingcute/react/core-regular/file-spreadsheet'
import McFileType from '@mingcute/react/core-regular/file-type'
import McFileUnknown from '@mingcute/react/core-regular/file-unknown'
import McFileUpload from '@mingcute/react/core-regular/file-upload'
import McFileWarning from '@mingcute/react/core-regular/file-warning'
import McFileXCorner from '@mingcute/react/core-regular/file-x-corner'
import McFileZip from '@mingcute/react/core-regular/file-zip'
import McFilter from '@mingcute/react/core-regular/filter'
import McFlag2 from '@mingcute/react/core-regular/flag-2'
import McFlash from '@mingcute/react/core-regular/flash'
import McFlask from '@mingcute/react/core-regular/flask'
import McFolder from '@mingcute/react/core-regular/folder'
import McFolderKanban from '@mingcute/react/core-regular/folder-kanban'
import McFolderMinus from '@mingcute/react/core-regular/folder-minus'
import McFolderOpen from '@mingcute/react/core-regular/folder-open'
import McFolderUpload from '@mingcute/react/core-regular/folder-upload'
import McFormula from '@mingcute/react/core-regular/formula'
import McForward2 from '@mingcute/react/core-regular/forward-2'
import McFullscreen from '@mingcute/react/core-regular/fullscreen'
import McFullscreenExit from '@mingcute/react/core-regular/fullscreen-exit'
import McGhost from '@mingcute/react/core-regular/ghost'
import McGitBranch from '@mingcute/react/core-regular/git-branch'
import McGitBranchPlus from '@mingcute/react/core-regular/git-branch-plus'
import McGithub from '@mingcute/react/core-regular/github'
import McGlobe from '@mingcute/react/core-regular/globe'
import McGroup from '@mingcute/react/core-regular/group'
import McHistory from '@mingcute/react/core-regular/history'
import McHome4 from '@mingcute/react/core-regular/home-4'
import McImageOff from '@mingcute/react/core-regular/image-off'
import McImagePlus from '@mingcute/react/core-regular/image-plus'
import McInbox from '@mingcute/react/core-regular/inbox'
import McInformation from '@mingcute/react/core-regular/information'
import McKey2 from '@mingcute/react/core-regular/key-2'
import McKeyboard from '@mingcute/react/core-regular/keyboard'
import McLayers from '@mingcute/react/core-regular/layers'
import McLeft from '@mingcute/react/core-regular/left'
import McLibrary from '@mingcute/react/core-regular/library'
import McLink from '@mingcute/react/core-regular/link'
import McLink2 from '@mingcute/react/core-regular/link-2'
import McListCheck from '@mingcute/react/core-regular/list-check'
import McListCheck3 from '@mingcute/react/core-regular/list-check-3'
import McListExpansion from '@mingcute/react/core-regular/list-expansion'
import McListPlus from '@mingcute/react/core-regular/list-plus'
import McLoading from '@mingcute/react/core-regular/loading'
import McLocate from '@mingcute/react/core-regular/locate'
import McLock from '@mingcute/react/core-regular/lock'
import McMagic2 from '@mingcute/react/core-regular/magic-2'
import McMail from '@mingcute/react/core-regular/mail'
import McMapPin from '@mingcute/react/core-regular/map-pin'
import McMenu from '@mingcute/react/core-regular/menu'
import McMessage4 from '@mingcute/react/core-regular/message-4'
import McMessageCircleQuestionMark from '@mingcute/react/core-regular/message-circle-question-mark'
import McMessageSquareText from '@mingcute/react/core-regular/message-square-text'
import McMinimize from '@mingcute/react/core-regular/minimize'
import McMonitor from '@mingcute/react/core-regular/monitor'
import McLaptop from '@mingcute/react/core-regular/laptop'
import McMoon from '@mingcute/react/core-regular/moon'
import McMore1 from '@mingcute/react/core-regular/more-1'
import McNotification from '@mingcute/react/core-regular/notification'
import McPackage from '@mingcute/react/core-regular/package'
import McPackage2 from '@mingcute/react/core-regular/package-2'
import McPalette from '@mingcute/react/core-regular/palette'
import McPen2 from '@mingcute/react/core-regular/pen-2'
import McPic from '@mingcute/react/core-regular/pic'
import McPin from '@mingcute/react/core-regular/pin'
import McPin2 from '@mingcute/react/core-regular/pin-2'
import McPlay from '@mingcute/react/core-regular/play'
import McPlugin2 from '@mingcute/react/core-regular/plugin-2'
import McPower from '@mingcute/react/core-regular/power'
import McPresentation2 from '@mingcute/react/core-regular/presentation-2'
import McQuestion from '@mingcute/react/core-regular/question'
import McQuoteLeft from '@mingcute/react/core-regular/quote-left'
import McRefresh2 from '@mingcute/react/core-regular/refresh-2'
import McRefreshAnticlockwise1 from '@mingcute/react/core-regular/refresh-anticlockwise-1'
import McRight from '@mingcute/react/core-regular/right'
import McRound from '@mingcute/react/core-regular/round'
import McRoute from '@mingcute/react/core-regular/route'
import McSafeShield from '@mingcute/react/core-regular/safe-shield'
import McSave from '@mingcute/react/core-regular/save'
import McScale from '@mingcute/react/core-regular/scale'
import McScan from '@mingcute/react/core-regular/scan'
import McScrollableList from '@mingcute/react/core-regular/scrollable-list'
import McSearch from '@mingcute/react/core-regular/search'
import McSearch3 from '@mingcute/react/core-regular/search-3'
import McSendPlane from '@mingcute/react/core-regular/send-plane'
import McServer from '@mingcute/react/core-regular/server'
import McServer2 from '@mingcute/react/core-regular/server-2'
import McSettings3 from '@mingcute/react/core-regular/settings-3'
import McSettings6 from '@mingcute/react/core-regular/settings-6'
import McShare2 from '@mingcute/react/core-regular/share-2'
import McShield from '@mingcute/react/core-regular/shield'
import McSidebarLeft from '@mingcute/react/core-regular/sidebar-left'
import McSidebarLeftClose from '@mingcute/react/core-regular/sidebar-left-close'
import McSidebarLeftOpen from '@mingcute/react/core-regular/sidebar-left-open'
import McSparkles from '@mingcute/react/core-regular/sparkles'
import McSquare from '@mingcute/react/core-regular/square'
import McStar from '@mingcute/react/core-regular/star'
import McStopCircle from '@mingcute/react/core-regular/stop-circle'
import McStorage from '@mingcute/react/core-regular/storage'
import McSun from '@mingcute/react/core-regular/sun'
import McTag from '@mingcute/react/core-regular/tag'
import McTag2 from '@mingcute/react/core-regular/tag-2'
import McTelescope from '@mingcute/react/core-regular/telescope'
import McTerminal from '@mingcute/react/core-regular/terminal'
import McTerminalBox from '@mingcute/react/core-regular/terminal-box'
import McTextDirectionLeft from '@mingcute/react/core-regular/text-direction-left'
import McThumbDown from '@mingcute/react/core-regular/thumb-down'
import McThumbUp from '@mingcute/react/core-regular/thumb-up'
import McTicket from '@mingcute/react/core-regular/ticket'
import McTime from '@mingcute/react/core-regular/time'
import McTool from '@mingcute/react/core-regular/tool'
import McTransferHorizontal from '@mingcute/react/core-regular/transfer-horizontal'
import McTransferVertical from '@mingcute/react/core-regular/transfer-vertical'
import McTranslate from '@mingcute/react/core-regular/translate'
import McUnlink from '@mingcute/react/core-regular/unlink'
import McUnlock from '@mingcute/react/core-regular/unlock'
import McUpload2 from '@mingcute/react/core-regular/upload-2'
import McUser3 from '@mingcute/react/core-regular/user-3'
import McUserAdd from '@mingcute/react/core-regular/user-add'
import McUserRemove from '@mingcute/react/core-regular/user-remove'
import McUserX from '@mingcute/react/core-regular/user-x'
import McVip2 from '@mingcute/react/core-regular/vip-2'
import McWallet from '@mingcute/react/core-regular/wallet'
import McWarning from '@mingcute/react/core-regular/warning'
import McWifiOff from '@mingcute/react/core-regular/wifi-off'
import McZaSortDescendingLetters from '@mingcute/react/core-regular/za-sort-descending-letters'
import McZoomIn from '@mingcute/react/core-regular/zoom-in'
import McZoomOut from '@mingcute/react/core-regular/zoom-out'
import McAddFilled from '@mingcute/react/core-filled/add'
import McAddCircleFilled from '@mingcute/react/core-filled/add-circle'
import McAddSquareFilled from '@mingcute/react/core-filled/add-square'
import McStarFilled from '@mingcute/react/core-filled/star'
import McCheckCircleFilled from '@mingcute/react/core-filled/check-circle'
import McInformationFilled from '@mingcute/react/core-filled/information'
import McWarningFilled from '@mingcute/react/core-filled/warning'
import McCloseCircleFilled from '@mingcute/react/core-filled/close-circle'
import McSquareFilled from '@mingcute/react/core-filled/square'

export type IconProps = Omit<MingcuteIconProps, 'ref'>
export type IconComponent = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>

/** Tags the rendered svg with `data-icon` (as Lucide's class names did) for tests and debugging. */
function named(Glyph: IconComponent, name: string): IconComponent {
  const Component = forwardRef<SVGSVGElement, IconProps>(function NamedIcon(props, ref) {
    return <Glyph ref={ref} data-icon={name} {...props} />
  })
  Component.displayName = name
  return Component
}

/**
 * Outline icon that switches to the solid glyph when a caller asks for a fill
 * (`fill="currentColor"` or the `fill-current` class), matching how the
 * previous stroke icons were filled in place.
 */
function fillable(outline: IconComponent, solid: IconComponent, displayName: string): IconComponent {
  const Component = forwardRef<SVGSVGElement, IconProps>(function FillableIcon({ fill, className, ...props }, ref) {
    const filled = (fill !== undefined && fill !== 'none') || /(^|\s)fill-current(\s|$)/.test(className ?? '')
    const Glyph = filled ? solid : outline
    return <Glyph ref={ref} data-icon={displayName} className={className} {...props} />
  })
  Component.displayName = displayName
  return Component
}

export const Star = /* @__PURE__ */ fillable(McStar, McStarFilled, 'star')
export const Square = /* @__PURE__ */ fillable(McSquare, McSquareFilled, 'square')

export const Activity = /* @__PURE__ */ named(McChartLine, 'activity')
export const AlertCircle = /* @__PURE__ */ named(McWarning, 'alert-circle')
export const AlertTriangle = /* @__PURE__ */ named(McAlert, 'alert-triangle')
export const AppWindow = /* @__PURE__ */ named(McAppWindow, 'app-window')
export const Archive = /* @__PURE__ */ named(McArchive, 'archive')
export const ArchiveRestore = /* @__PURE__ */ named(McArchiveRestore, 'archive-restore')
export const ArrowDown = /* @__PURE__ */ named(McArrowDown, 'arrow-down')
export const ArrowDownAZ = /* @__PURE__ */ named(McAzSortAscendingLetters, 'arrow-down-az')
export const ArrowDownRight = /* @__PURE__ */ named(McArrowRightDown, 'arrow-down-right')
export const ArrowLeft = /* @__PURE__ */ named(McArrowLeft, 'arrow-left')
export const ArrowLeftRight = /* @__PURE__ */ named(McTransferHorizontal, 'arrow-left-right')
export const ArrowRight = /* @__PURE__ */ named(McArrowRight, 'arrow-right')
export const ArrowRightLeft = /* @__PURE__ */ named(McTransferHorizontal, 'arrow-right-left')
export const ArrowUp = /* @__PURE__ */ named(McArrowUp, 'arrow-up')
export const ArrowUpAZ = /* @__PURE__ */ named(McZaSortDescendingLetters, 'arrow-up-az')
export const ArrowUpDown = /* @__PURE__ */ named(McTransferVertical, 'arrow-up-down')
export const ArrowUpRight = /* @__PURE__ */ named(McArrowRightUp, 'arrow-up-right')
export const AudioWaveform = /* @__PURE__ */ named(McAudioWaveform, 'audio-waveform')
export const Ban = /* @__PURE__ */ named(McBan, 'ban')
export const BarChart3 = /* @__PURE__ */ named(McChartBar, 'bar-chart-3')
export const Bell = /* @__PURE__ */ named(McNotification, 'bell')
export const Blocks = /* @__PURE__ */ named(McPlugin2, 'blocks')
export const Bot = /* @__PURE__ */ named(McRobot, 'bot')
export const Command = /* @__PURE__ */ named(McCommand, 'command')
export const Puzzle = /* @__PURE__ */ named(McPlugin, 'puzzle')
export const BookOpen = /* @__PURE__ */ named(McBook6, 'book-open')
export const BookText = /* @__PURE__ */ named(McBookText, 'book-text')
export const Box = /* @__PURE__ */ named(McBox, 'box')
export const Brain = /* @__PURE__ */ named(McBrain, 'brain')
export const Briefcase = /* @__PURE__ */ named(McBriefcase, 'briefcase')
export const Brush = /* @__PURE__ */ named(McBrush, 'brush')
export const Bug = /* @__PURE__ */ named(McBug, 'bug')
export const Building2 = /* @__PURE__ */ named(McBuilding2, 'building-2')
export const Cable = /* @__PURE__ */ named(McCable, 'cable')
export const CalendarCheck = /* @__PURE__ */ named(McCalendarCheck2, 'calendar-check')
export const Camera = /* @__PURE__ */ named(McCamera, 'camera')
export const ChartNoAxesColumnIncreasing = /* @__PURE__ */ named(McChartNoAxesColumnIncreasing, 'chart-no-axes-column-increasing')
export const ChartNoAxesCombined = /* @__PURE__ */ named(McChartNoAxesCombined, 'chart-no-axes-combined')
export const Check = /* @__PURE__ */ named(McCheck, 'check')
export const CheckCheck = /* @__PURE__ */ named(McChecks, 'check-check')
export const CheckCircle2 = /* @__PURE__ */ named(McCheckCircle, 'check-circle-2')
export const ChevronDown = /* @__PURE__ */ named(McDown, 'chevron-down')
export const ChevronLeft = /* @__PURE__ */ named(McLeft, 'chevron-left')
export const ChevronRight = /* @__PURE__ */ named(McRight, 'chevron-right')
export const ChevronsRight = /* @__PURE__ */ named(McArrowsRight, 'chevrons-right')
export const Circle = /* @__PURE__ */ named(McRound, 'circle')
export const CircleAlert = /* @__PURE__ */ named(McWarning, 'circle-alert')
export const CircleCheck = /* @__PURE__ */ named(McCheckCircle, 'circle-check')
export const CircleDollarSign = /* @__PURE__ */ named(McCurrencyDollar, 'circle-dollar-sign')
export const CircleDotDashed = /* @__PURE__ */ named(McCircleDotDashed, 'circle-dot-dashed')
export const CircleHelp = /* @__PURE__ */ named(McQuestion, 'circle-help')
export const CirclePlus = /* @__PURE__ */ named(McAddCircleFilled, 'circle-plus')
export const CircleX = /* @__PURE__ */ named(McCloseCircle, 'circle-x')
export const Clock = /* @__PURE__ */ named(McTime, 'clock')
export const Clock3 = /* @__PURE__ */ named(McTime, 'clock-3')
export const Cloud = /* @__PURE__ */ named(McCloud, 'cloud')
export const Code2 = /* @__PURE__ */ named(McCode, 'code-2')
export const CodeXml = /* @__PURE__ */ named(McCode, 'code-xml')
export const Coins = /* @__PURE__ */ named(McCoin, 'coins')
export const Compass = /* @__PURE__ */ named(McCompass, 'compass')
export const Copy = /* @__PURE__ */ named(McCopy2, 'copy')
export const CornerDownLeft = /* @__PURE__ */ named(McCornerDownLeft, 'corner-down-left')
export const Cpu = /* @__PURE__ */ named(McChip, 'cpu')
export const CreditCard = /* @__PURE__ */ named(McBankCard, 'credit-card')
export const Crown = /* @__PURE__ */ named(McVip2, 'crown')
export const Database = /* @__PURE__ */ named(McServer, 'database')
export const Download = /* @__PURE__ */ named(McDownload2, 'download')
export const Eraser = /* @__PURE__ */ named(McEraser, 'eraser')
export const ExternalLink = /* @__PURE__ */ named(McExternalLink, 'external-link')
export const Eye = /* @__PURE__ */ named(McEye, 'eye')
export const EyeOff = /* @__PURE__ */ named(McEyeOff, 'eye-off')
export const File = /* @__PURE__ */ named(McFile, 'file')
export const FileArchive = /* @__PURE__ */ named(McFileZip, 'file-archive')
export const FileClock = /* @__PURE__ */ named(McFileClock, 'file-clock')
export const FileCode = /* @__PURE__ */ named(McFileCode, 'file-code')
export const FileCode2 = /* @__PURE__ */ named(McFileCode, 'file-code-2')
export const FileDown = /* @__PURE__ */ named(McFileDownload, 'file-down')
export const FileImage = /* @__PURE__ */ named(McFileImage, 'file-image')
export const FileQuestion = /* @__PURE__ */ named(McFileUnknown, 'file-question')
export const FileSearch = /* @__PURE__ */ named(McFileSearch, 'file-search')
export const FileSpreadsheet = /* @__PURE__ */ named(McFileSpreadsheet, 'file-spreadsheet')
export const FileText = /* @__PURE__ */ named(McDocument, 'file-text')
export const FileType = /* @__PURE__ */ named(McFileType, 'file-type')
export const FileType2 = /* @__PURE__ */ named(McFileType, 'file-type-2')
export const FileUp = /* @__PURE__ */ named(McFileUpload, 'file-up')
export const FileWarning = /* @__PURE__ */ named(McFileWarning, 'file-warning')
export const FileX2 = /* @__PURE__ */ named(McFileXCorner, 'file-x-2')
export const Files = /* @__PURE__ */ named(McDocuments, 'files')
export const Filter = /* @__PURE__ */ named(McFilter, 'filter')
export const Flag = /* @__PURE__ */ named(McFlag2, 'flag')
export const FlaskConical = /* @__PURE__ */ named(McFlask, 'flask-conical')
export const Folder = /* @__PURE__ */ named(McFolder, 'folder')
export const FolderClosed = /* @__PURE__ */ named(McFolder, 'folder-closed')
export const FolderKanban = /* @__PURE__ */ named(McFolderKanban, 'folder-kanban')
export const FolderMinus = /* @__PURE__ */ named(McFolderMinus, 'folder-minus')
export const FolderOpen = /* @__PURE__ */ named(McFolderOpen, 'folder-open')
export const FolderUp = /* @__PURE__ */ named(McFolderUpload, 'folder-up')
export const Ghost = /* @__PURE__ */ named(McGhost, 'ghost')
export const GitBranch = /* @__PURE__ */ named(McGitBranch, 'git-branch')
export const GitBranchPlus = /* @__PURE__ */ named(McGitBranchPlus, 'git-branch-plus')
export const Github = /* @__PURE__ */ named(McGithub, 'github')
export const Globe = /* @__PURE__ */ named(McGlobe, 'globe')
export const Globe2 = /* @__PURE__ */ named(McEarth, 'globe-2')
export const GripHorizontal = /* @__PURE__ */ named(McDotsHorizontal, 'grip-horizontal')
export const GripVertical = /* @__PURE__ */ named(McDots, 'grip-vertical')
export const HardDrive = /* @__PURE__ */ named(McStorage, 'hard-drive')
export const HelpCircle = /* @__PURE__ */ named(McQuestion, 'help-circle')
export const History = /* @__PURE__ */ named(McHistory, 'history')
export const Home = /* @__PURE__ */ named(McHome4, 'home')
export const Image = /* @__PURE__ */ named(McPic, 'image')
export const ImageIcon = /* @__PURE__ */ named(McPic, 'image-icon')
export const ImageOff = /* @__PURE__ */ named(McImageOff, 'image-off')
export const ImagePlus = /* @__PURE__ */ named(McImagePlus, 'image-plus')
export const Inbox = /* @__PURE__ */ named(McInbox, 'inbox')
export const Info = /* @__PURE__ */ named(McInformation, 'info')
export const KeyRound = /* @__PURE__ */ named(McKey2, 'key-round')
export const Keyboard = /* @__PURE__ */ named(McKeyboard, 'keyboard')
export const Languages = /* @__PURE__ */ named(McTranslate, 'languages')
export const Layers = /* @__PURE__ */ named(McLayers, 'layers')
export const LayoutDashboard = /* @__PURE__ */ named(McDashboard, 'layout-dashboard')
export const Library = /* @__PURE__ */ named(McLibrary, 'library')
export const LibraryBig = /* @__PURE__ */ named(McLibrary, 'library-big')
export const Lightbulb = /* @__PURE__ */ named(McBulb, 'lightbulb')
export const Link = /* @__PURE__ */ named(McLink, 'link')
export const Link2 = /* @__PURE__ */ named(McLink2, 'link-2')
export const Link2Off = /* @__PURE__ */ named(McUnlink, 'link-2-off')
export const List = /* @__PURE__ */ named(McListCheck, 'list')
export const ListChecks = /* @__PURE__ */ named(McListCheck3, 'list-checks')
export const ListPlus = /* @__PURE__ */ named(McListPlus, 'list-plus')
export const ListTree = /* @__PURE__ */ named(McListExpansion, 'list-tree')
export const Loader2 = /* @__PURE__ */ named(McLoading, 'loader-2')
export const LoaderCircle = /* @__PURE__ */ named(McLoading, 'loader-circle')
export const LocateFixed = /* @__PURE__ */ named(McLocate, 'locate-fixed')
export const Lock = /* @__PURE__ */ named(McLock, 'lock')
export const LockKeyhole = /* @__PURE__ */ named(McLock, 'lock-keyhole')
export const LogIn = /* @__PURE__ */ named(McEnterDoor, 'log-in')
export const LogOut = /* @__PURE__ */ named(McExit, 'log-out')
export const Mail = /* @__PURE__ */ named(McMail, 'mail')
export const MapPin = /* @__PURE__ */ named(McMapPin, 'map-pin')
export const Maximize2 = /* @__PURE__ */ named(McFullscreen, 'maximize-2')
export const Megaphone = /* @__PURE__ */ named(McAnnouncement, 'megaphone')
export const Menu = /* @__PURE__ */ named(McMenu, 'menu')
export const MessageCircleQuestion = /* @__PURE__ */ named(McMessageCircleQuestionMark, 'message-circle-question')
export const MessageSquare = /* @__PURE__ */ named(McMessage4, 'message-square')
export const MessageSquareText = /* @__PURE__ */ named(McMessageSquareText, 'message-square-text')
export const Minimize2 = /* @__PURE__ */ named(McFullscreenExit, 'minimize-2')
export const Minus = /* @__PURE__ */ named(McMinimize, 'minus')
export const Laptop = /* @__PURE__ */ named(McLaptop, 'laptop')
export const Monitor = /* @__PURE__ */ named(McMonitor, 'monitor')
export const MonitorUp = /* @__PURE__ */ named(McMonitor, 'monitor-up')
export const Moon = /* @__PURE__ */ named(McMoon, 'moon')
export const MoreHorizontal = /* @__PURE__ */ named(McMore1, 'more-horizontal')
export const Network = /* @__PURE__ */ named(McChartNetwork, 'network')
export const PackageCheck = /* @__PURE__ */ named(McPackage2, 'package-check')
export const PackageOpen = /* @__PURE__ */ named(McPackage, 'package-open')
export const Palette = /* @__PURE__ */ named(McPalette, 'palette')
export const PanelLeft = /* @__PURE__ */ named(McSidebarLeft, 'panel-left')
export const PanelLeftClose = /* @__PURE__ */ named(McSidebarLeftClose, 'panel-left-close')
export const PanelLeftOpen = /* @__PURE__ */ named(McSidebarLeftOpen, 'panel-left-open')
export const Paperclip = /* @__PURE__ */ named(McAttachment, 'paperclip')
export const Pen = /* @__PURE__ */ named(McPen2, 'pen')
export const PenLine = /* @__PURE__ */ named(McEdit4, 'pen-line')
export const Pencil = /* @__PURE__ */ named(McEdit2, 'pencil')
export const Pin = /* @__PURE__ */ named(McPin, 'pin')
export const PinOff = /* @__PURE__ */ named(McPin2, 'pin-off')
export const Play = /* @__PURE__ */ named(McPlay, 'play')
export const Plus = /* @__PURE__ */ named(McAddFilled, 'plus')
export const PowerOff = /* @__PURE__ */ named(McPower, 'power-off')
export const Presentation = /* @__PURE__ */ named(McPresentation2, 'presentation')
export const Quote = /* @__PURE__ */ named(McQuoteLeft, 'quote')
export const ReceiptText = /* @__PURE__ */ named(McBill, 'receipt-text')
export const Redo2 = /* @__PURE__ */ named(McForward2, 'redo-2')
export const RefreshCw = /* @__PURE__ */ named(McRefresh2, 'refresh-cw')
export const RotateCcw = /* @__PURE__ */ named(McRefreshAnticlockwise1, 'rotate-ccw')
export const RotateCw = /* @__PURE__ */ named(McClockwise, 'rotate-cw')
export const Save = /* @__PURE__ */ named(McSave, 'save')
export const Scale = /* @__PURE__ */ named(McScale, 'scale')
export const Scan = /* @__PURE__ */ named(McScan, 'scan')
export const ScrollText = /* @__PURE__ */ named(McScrollableList, 'scroll-text')
export const Search = /* @__PURE__ */ named(McSearch, 'search')
export const Send = /* @__PURE__ */ named(McSendPlane, 'send')
export const ServerCog = /* @__PURE__ */ named(McServer2, 'server-cog')
export const Settings = /* @__PURE__ */ named(McSettings3, 'settings')
export const Settings2 = /* @__PURE__ */ named(McSettings6, 'settings-2')
export const Share2 = /* @__PURE__ */ named(McShare2, 'share-2')
export const ShieldAlert = /* @__PURE__ */ named(McShield, 'shield-alert')
export const ShieldBan = /* @__PURE__ */ named(McShield, 'shield-ban')
export const ShieldCheck = /* @__PURE__ */ named(McSafeShield, 'shield-check')
export const Sigma = /* @__PURE__ */ named(McFormula, 'sigma')
export const SlidersHorizontal = /* @__PURE__ */ named(McSettings6, 'sliders-horizontal')
export const Smartphone = /* @__PURE__ */ named(McCellphone, 'smartphone')
export const Sparkles = /* @__PURE__ */ named(McSparkles, 'sparkles')
export const SquarePlus = /* @__PURE__ */ named(McAddSquareFilled, 'square-plus')
export const SquareTerminal = /* @__PURE__ */ named(McTerminalBox, 'square-terminal')
export const StopCircle = /* @__PURE__ */ named(McStopCircle, 'stop-circle')
export const Sun = /* @__PURE__ */ named(McSun, 'sun')
export const Tag = /* @__PURE__ */ named(McTag, 'tag')
export const Tags = /* @__PURE__ */ named(McTag2, 'tags')
export const Telescope = /* @__PURE__ */ named(McTelescope, 'telescope')
export const Terminal = /* @__PURE__ */ named(McTerminal, 'terminal')
export const TextSearch = /* @__PURE__ */ named(McSearch3, 'text-search')
export const ThumbsDown = /* @__PURE__ */ named(McThumbDown, 'thumbs-down')
export const ThumbsUp = /* @__PURE__ */ named(McThumbUp, 'thumbs-up')
export const Ticket = /* @__PURE__ */ named(McTicket, 'ticket')
export const Trash2 = /* @__PURE__ */ named(McDelete2, 'trash-2')
export const TriangleAlert = /* @__PURE__ */ named(McAlert, 'triangle-alert')
export const Undo2 = /* @__PURE__ */ named(McBack2, 'undo-2')
export const Unlink = /* @__PURE__ */ named(McUnlink, 'unlink')
export const Unlock = /* @__PURE__ */ named(McUnlock, 'unlock')
export const Upload = /* @__PURE__ */ named(McUpload2, 'upload')
export const User = /* @__PURE__ */ named(McUser3, 'user')
export const UserMinus = /* @__PURE__ */ named(McUserRemove, 'user-minus')
export const UserPlus = /* @__PURE__ */ named(McUserAdd, 'user-plus')
export const UserRound = /* @__PURE__ */ named(McUser3, 'user-round')
export const UserX = /* @__PURE__ */ named(McUserX, 'user-x')
export const Users = /* @__PURE__ */ named(McGroup, 'users')
export const Wallet = /* @__PURE__ */ named(McWallet, 'wallet')
export const Wand2 = /* @__PURE__ */ named(McMagic2, 'wand-2')
export const Waypoints = /* @__PURE__ */ named(McRoute, 'waypoints')
export const WifiOff = /* @__PURE__ */ named(McWifiOff, 'wifi-off')
export const WrapText = /* @__PURE__ */ named(McTextDirectionLeft, 'wrap-text')
export const Wrench = /* @__PURE__ */ named(McTool, 'wrench')
export const X = /* @__PURE__ */ named(McClose, 'x')
export const XCircle = /* @__PURE__ */ named(McCloseCircle, 'x-circle')
export const Zap = /* @__PURE__ */ named(McFlash, 'zap')
export const ZoomIn = /* @__PURE__ */ named(McZoomIn, 'zoom-in')
export const ZoomOut = /* @__PURE__ */ named(McZoomOut, 'zoom-out')

/** Solid status glyphs for compact feedback (toasts, inline notices). */
export const SuccessSolid = /* @__PURE__ */ named(McCheckCircleFilled, 'success-solid')
export const InfoSolid = /* @__PURE__ */ named(McInformationFilled, 'info-solid')
export const WarningSolid = /* @__PURE__ */ named(McWarningFilled, 'warning-solid')
export const DangerSolid = /* @__PURE__ */ named(McCloseCircleFilled, 'danger-solid')
