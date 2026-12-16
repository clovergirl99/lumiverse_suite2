import type { SuiteHostContext } from '../suite'

const CLOSED_NAVIGATION_CSS = `
/* Keep the existing tab and Settings buttons in view while the panel is closed. */
[data-app-root]:not([data-duo-layout]) > :has(> [data-lumiverse-surface="viewport-drawer"]):not([data-duo-drawer]) {
  transform: none !important;
}

[data-app-root]:not([data-duo-layout]) > :not([data-duo-drawer]) > [data-lumiverse-surface="viewport-drawer"] {
  display: flex !important;
  width: max-content !important;
  pointer-events: none;
  overflow: visible;
}

[data-app-root]:not([data-duo-layout]) > :not([data-duo-drawer]) > [data-lumiverse-surface="viewport-drawer"] > :not([data-spindle-mount="sidebar"]),
[data-app-root]:not([data-duo-layout]) > :has(> [data-lumiverse-surface="viewport-drawer"]):not([data-duo-drawer]) > button {
  display: none !important;
}

[data-app-root]:not([data-duo-layout]) > :not([data-duo-drawer]) > [data-lumiverse-surface="viewport-drawer"] > [data-spindle-mount="sidebar"] {
  display: flex !important;
  position: relative !important;
  inset: auto !important;
  transform: none !important;
  visibility: visible !important;
  pointer-events: auto;
}

@media (max-width: 600px) {
  [data-app-root]:not([data-duo-layout]) > :has(> [data-lumiverse-surface="viewport-drawer"]):not([data-duo-drawer]) {
    position: relative !important;
    inset: auto !important;
    order: -1;
    flex: none;
  }

  [data-app-root]:not([data-duo-layout]) > :not([data-duo-drawer]) > [data-lumiverse-surface="viewport-drawer"] {
    width: 100% !important;
    height: auto;
  }
}`

export function installDrawerNavigation(ctx: Pick<SuiteHostContext, 'dom' | 'ui'>): () => void {
  const events = ctx.ui?.events
  if (!events?.getDrawerState || !events.onDrawerChange) return () => undefined

  let removeStyle: (() => void) | undefined
  const update = ({ open }: { open: boolean }) => {
    if (open) {
      removeStyle?.()
      removeStyle = undefined
    } else {
      removeStyle ??= ctx.dom.addStyle(CLOSED_NAVIGATION_CSS)
    }
  }

  const unsubscribe = events.onDrawerChange(update)
  try {
    update(events.getDrawerState())
  } catch (error) {
    unsubscribe()
    throw error
  }

  return () => {
    try {
      unsubscribe()
    } finally {
      removeStyle?.()
      removeStyle = undefined
    }
  }
}
