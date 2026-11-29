/**
 * Placement for the usage panel's portal.
 *
 * DSH 0.2.2 stopped exporting `useAnchoredPosition` from
 * `dsh-client-ui-primitives`. The old import kept type-checking against the
 * plugin's own node_modules but was `undefined` at runtime, so calling it threw
 * while rendering and the whole usage pill disappeared. This hook measures the
 * anchor and the panel itself, so it depends on nothing the host may remove.
 *
 * Ported from the reference implementation (`dsh-plugin-subscriptions`, the
 * 0.2.2 migration).
 */
import { useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'

/**
 * Place a panel above its trigger, kept inside the viewport.
 * @param anchor - the trigger's box.
 * @param panel - the panel's measured box.
 * @param viewport - the window's inner size.
 * @param gap - space between trigger and panel.
 * @param margin - smallest distance from any viewport edge.
 * @returns the panel's viewport coordinates.
 */
export function badgePosition(
  anchor: Pick<DOMRect, 'left' | 'top' | 'bottom'>,
  panel: Pick<DOMRect, 'width' | 'height'>,
  viewport: { width: number; height: number },
  gap: number,
  margin: number,
): { left: number; top: number } {
  const clamp = (value: number, max: number): number => Math.max(margin, Math.min(value, Math.max(margin, max)))
  const above = anchor.top - gap - panel.height
  const preferredTop = above >= margin ? above : anchor.bottom + gap
  return {
    left: clamp(anchor.left, viewport.width - margin - panel.width),
    top: clamp(preferredTop, viewport.height - margin - panel.height),
  }
}

/**
 * Measure before paint, then follow scroll, resize and content-size changes.
 * @param open - whether the panel is shown.
 * @param anchorRef - the trigger element.
 * @param panelRef - the portal panel.
 * @param gap - space between trigger and panel.
 * @param margin - smallest distance from any viewport edge.
 * @returns the position, or null before the first measurement.
 */
export function useBadgePosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  gap: number,
  margin: number,
): { left: number; top: number } | null {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    const anchor = anchorRef.current
    const panel = panelRef.current
    if (anchor === null || panel === null) return
    const place = (): void => {
      const next = badgePosition(
        anchor.getBoundingClientRect(),
        panel.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        gap,
        margin,
      )
      setPosition(previous => previous?.left === next.left && previous.top === next.top ? previous : next)
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    observer?.observe(anchor)
    observer?.observe(panel)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      observer?.disconnect()
    }
  }, [open, anchorRef, panelRef, gap, margin])
  return position
}
