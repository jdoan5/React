/** The two element methods revealPanel needs, so it can be tested without a DOM. */
export interface PanelTarget {
  scrollIntoView(options: ScrollIntoViewOptions): void
  focus(options: FocusOptions): void
}

/**
 * Scrolls a panel into view and moves focus into it, so the focus ring is not
 * left on a control far below what is now on screen, and the next Tab starts in
 * the panel. preventScroll stops focus from jumping ahead of a smooth scroll.
 */
export function revealPanel(panel: PanelTarget, reduceMotion: boolean): void {
  panel.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' })
  panel.focus({ preventScroll: true })
}
