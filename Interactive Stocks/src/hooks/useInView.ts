import { useCallback, useState, type RefCallback } from 'react'

/**
 * Whether an element is on screen, or within `rootMargin` of it, so a row can
 * wait to request its own data until someone could actually see it.
 *
 * Not latched: when the element leaves the screen this goes back to false, so a
 * row scrolled past before its turn in the request queue cancels that request
 * before it costs a call.
 *
 * The observer uses the implicit root (the viewport), and that intersection is
 * clipped by every scrolling ancestor: a row hidden inside the watchlist's own
 * scroll box counts as not visible even while the box itself is on screen.
 * `rootMargin` widens only the viewport, not that box.
 */
export function useInView<T extends Element>(
  rootMargin = '100px',
): readonly [ref: RefCallback<T>, inView: boolean] {
  // Where IntersectionObserver does not exist, everything counts as visible from
  // the first render, so no effect ever has to set state synchronously.
  const [inView, setInView] = useState(() => typeof IntersectionObserver === 'undefined')

  // A React 19 callback ref with cleanup: the observer lives exactly as long as
  // the element it watches, and state is set only from its callback.
  const ref = useCallback(
    (node: T | null) => {
      if (!node || typeof IntersectionObserver === 'undefined') return
      const observer = new IntersectionObserver(
        (entries) => {
          // Several entries can arrive in one batch; the newest is the current state.
          const latest = entries[entries.length - 1]
          if (latest) setInView(latest.isIntersecting)
        },
        { rootMargin },
      )
      observer.observe(node)
      return () => observer.disconnect()
    },
    [rootMargin],
  )

  return [ref, inView] as const
}
