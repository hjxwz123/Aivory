const { copyFile } = require('node:fs/promises')
const path = require('node:path')

const hasMacIdentity = Boolean(process.env.CSC_LINK || process.env.CSC_NAME)
const macEntitlements = hasMacIdentity ? 'entitlements.mac.plist' : 'entitlements.mac.adhoc.plist'

async function copyMacRuntimeLicenses({ electronPlatformName, packager, appOutDir }) {
  if (electronPlatformName !== 'darwin') return

  // electron-builder removes the copies beside Electron.app when it renames
  // the bundle. Preserve the notices from the extracted runtime before that.
  const resources = path.join(appOutDir, packager.info.framework.distMacOsAppName, 'Contents', 'Resources')
  await Promise.all([
    copyFile(path.join(appOutDir, 'LICENSE'), path.join(resources, 'LICENSE.electron.txt')),
    copyFile(path.join(appOutDir, 'LICENSES.chromium.html'), path.join(resources, 'LICENSES.chromium.html')),
  ])
}

module.exports = {
  appId: 'com.aivory.desktop',
  productName: 'Aivory',
  forceCodeSigning: process.platform === 'darwin' && hasMacIdentity,
  directories: {
    app: 'generated/app',
    output: 'release',
  },
  files: ['package.json', '*.cjs', 'offline.*', 'server.*', 'assets/**/*', 'web/**/*', 'agent/**/*'],
  asar: true,
  afterExtract: copyMacRuntimeLicenses,
  // Native addons cannot load from inside the archive (the agent SDK ships
  // prebuilt terminal helpers it does not use in work mode, but may probe).
  asarUnpack: ['**/*.node', '**/node_modules/node-pty/prebuilds/**', '**/node_modules/node-pty/build/Release/**'],
  npmRebuild: false,
  // fd and rg for work mode's find and grep tools, prepared by build.mjs for the target platform.
  extraResources: process.env.AIVORY_SEARCH_TOOLS ? [{ from: process.env.AIVORY_SEARCH_TOOLS, to: 'bin' }] : [],
  artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
  icon: 'generated/app/assets/icon.png',
  mac: {
    target: ['dmg', 'zip'],
    // A modified Electron bundle must be re-signed, even without a Developer ID.
    identity: hasMacIdentity ? undefined : '-',
    hardenedRuntime: true,
    entitlements: macEntitlements,
    entitlementsInherit: macEntitlements,
    notarize: Boolean(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID),
    category: 'public.app-category.productivity',
    extendInfo: {
      NSMicrophoneUsageDescription: 'Aivory uses the microphone for voice messages and transcription.',
      CFBundleDocumentTypes: [{
        CFBundleTypeName: 'Folder',
        CFBundleTypeRole: 'Viewer',
        LSHandlerRank: 'Alternate',
        LSItemContentTypes: ['public.folder'],
      }],
    },
  },
  win: { target: ['nsis'] },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
  },
  linux: {
    target: ['AppImage', 'deb'],
    category: 'Office',
    maintainer: 'Aivory contributors',
  },
}
