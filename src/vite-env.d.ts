/// <reference types="vite/client" />

// §23 version probe — the build id baked in by vite.config.ts `define`.
declare const __APP_VERSION__: string
// Public package version shared by the web About page and desktop build.
declare const __RELEASE_VERSION__: string
/** True only in the desktop build (VITE_AIVORY_DESKTOP=true); enables work mode. */
declare const __AIVORY_DESKTOP_AGENT__: boolean

declare module '*.css' {}
declare module '*.svg' {
  const src: string
  export default src
}
// Self-hosted @fontsource packages are CSS-only (no type declarations); these
// are side-effect imports that register @font-face rules.
declare module '@fontsource-variable/*'
