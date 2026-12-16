import { expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { installDrawerNavigation } from '../../src/shared/drawer-navigation'
import type { SuiteHostContext } from '../../src/suite'

test('keeps the native navigation on screen while closed and restores the normal open drawer', () => {
  const { window } = new JSDOM('<div data-app-root><main></main><div id="wrapper"><button id="handle"></button><div data-lumiverse-surface="viewport-drawer"><div data-spindle-mount="sidebar"><button>Settings</button></div><div id="panel"></div></div></div></div>')
  const doc = window.document
  let notify: ((state: { open: boolean }) => void) | undefined
  const host = {
    dom: { addStyle(css: string) {
      const style = doc.createElement('style')
      style.textContent = css
      doc.head.append(style)
      return () => { style.remove() }
    } },
    ui: { events: {
      getDrawerState: () => ({ open: false }),
      onDrawerChange(listener: (state: { open: boolean }) => void) {
        notify = listener
        return () => { notify = undefined }
      },
    } },
  } as unknown as Pick<SuiteHostContext, 'dom' | 'ui'>
  const stop = installDrawerNavigation(host)
  try {
    const style = (selector: string) => window.getComputedStyle(doc.querySelector(selector)!)
    expect(style('#wrapper').transform).toBe('none')
    expect(style('#panel').display).toBe('none')
    expect(style('#handle').display).toBe('none')
    expect(style('[data-spindle-mount="sidebar"]').visibility).toBe('visible')
    expect(doc.querySelector('style')?.textContent).toContain('@media (max-width: 600px)')
    notify?.({ open: true })
    expect(doc.querySelector('style')).toBeNull()
    expect(style('#panel').display).toBe('block')
    notify?.({ open: false })
    notify?.({ open: false })
    expect(doc.querySelectorAll('style')).toHaveLength(1)
    doc.documentElement.classList.add('sidebar-ux-canvas-main-active')
    expect(style('#handle').display).toBe('inline-block')
    expect(style('#panel').display).toBe('block')
    doc.documentElement.classList.remove('sidebar-ux-canvas-main-active')
    expect(style('#panel').display).toBe('none')
    doc.getElementById('wrapper')?.setAttribute('data-duo-drawer', '')
    expect(style('#panel').display).toBe('block')
  } finally {
    stop()
    expect(notify).toBeUndefined()
    expect(doc.querySelector('style')).toBeNull()
    window.close()
  }
})
