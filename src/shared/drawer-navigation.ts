import type { SuiteHostContext } from '../suite'

// Canvas owns the taskbar when it takes over the primary drawer.
const NATIVE_APP = 'html:not(.sidebar-ux-canvas-main-active) [data-app-root]:not([data-duo-layout])'
const DRAWER_WRAPPER = `${NATIVE_APP} > :has(> [data-lumiverse-surface="viewport-drawer"]):not([data-duo-drawer])`
const DRAWER = `${NATIVE_APP} > :not([data-duo-drawer]) > [data-lumiverse-surface="viewport-drawer"]`

const CLOSED_NAVIGATION_CSS = `
/* Keep the existing tab and Settings buttons in view while the panel is closed. */
${DRAWER_WRAPPER} {
  transform: none !important;
}

${DRAWER} {
  display: flex !important;
  width: max-content !important;
  pointer-events: none;
  overflow: visible;
}

${DRAWER} > :not([data-spindle-mount="sidebar"]),
${DRAWER_WRAPPER} > button {
  display: none !important;
}

${DRAWER} > [data-spindle-mount="sidebar"] {
  display: flex !important;
  position: relative !important;
  inset: auto !important;
  transform: none !important;
  visibility: visible !important;
  pointer-events: auto;
}

@media (max-width: 600px) {
  ${DRAWER_WRAPPER} {
    position: relative !important;
    inset: auto !important;
    order: -1;
    flex: none;
  }

  ${DRAWER} {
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
