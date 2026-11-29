/**
 * Ambient declarations for shell platform modules this package imports at
 * VALUE level but cannot resolve at typecheck time.
 *
 * `@deepseek-ai/dsh-client-ui-primitives` is deliberately NOT declared here any
 * more: the package IS a devDependency, so a hand-written mirror only shadowed
 * the real contract — it kept declaring `useAnchoredPosition` after DSH 0.2.2
 * removed that export, which type-checked fine and threw at runtime, blanking the
 * usage pill. The real types now decide.
 *
 * `@deepseek-ai/dsh-client-ui-attachment` is deliberately absent: since
 * web-app rc.8 its browser module exports only the cordis plugin surface, so
 * this package renders its own gallery (src/client/ImageGallery.tsx) instead
 * of importing platform components.
 */

declare module 'react-dom' {
  export function createPortal(
    children: import('react').ReactNode,
    container: Element | DocumentFragment,
    key?: null | string,
  ): import('react').ReactPortal
}
