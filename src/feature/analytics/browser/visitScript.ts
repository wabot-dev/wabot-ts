import { createHash } from 'node:crypto'

import { VISIT_FIELD } from '../requestVisit'

export const VISIT_ROUTE = '/_wabot/visit'
/** What the server tells the script of each page, as JSON in the page itself. */
export const PAGE_INFO_ID = 'wabot-visit'

/**
 * What measures in the browser. Plain JavaScript in a file of its own, so a page
 * needs no bundler nor an exception in its Content-Security-Policy.
 *
 * It keeps the visit in memory, and in `sessionStorage` only if the server says
 * so. `window.__wabotVisit` is how `callAction`, the navigation and the islands
 * reach it; a page with no bundler imports the functions from this same file.
 */
export const VISIT_SCRIPT = `const ROUTE = '${VISIT_ROUTE}'
const KEPT = 'wabot-visit'
const FIELD = '${VISIT_FIELD}'

function create() {
  let info = read()
  let on = false
  let arrived = false
  let kept = false
  let turn = Promise.resolve()
  const api = { token: undefined, start, stop, remember, page }

  try {
    api.token = sessionStorage.getItem(KEPT) || undefined
    kept = !!api.token
  } catch {}

  function read() {
    try {
      return JSON.parse(document.getElementById(KEPT).textContent)
    } catch {
      return null
    }
  }

  function keep(token) {
    try {
      if (token) sessionStorage.setItem(KEPT, token)
      else sessionStorage.removeItem(KEPT)
    } catch {}
    kept = !!token
  }

  function post(body) {
    return fetch(ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, visit: api.token }),
      keepalive: true,
    })
      .then((res) => (res.status === 200 ? res.json() : null))
      .catch(() => null)
  }

  function seen() {
    if (!on || !info) return
    const page = {
      url: location.href,
      referrer: arrived ? undefined : document.referrer,
      path: info.path,
      data: info.data,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }
    arrived = true
    turn = turn.then(() => post({ page })).then((answer) => {
      if (!on || !answer || !answer.visit) return
      api.token = answer.visit
      if (answer.keep || kept) keep(answer.visit)
    })
  }

  function start() {
    if (on) return
    on = true
    if (api.token === 'off') api.token = undefined
    if (document.prerendering) document.addEventListener('prerenderingchange', seen, { once: true })
    else seen()
  }

  /** What is called from this page says so, and the server does not look for its visit. */
  function stop() {
    on = false
    api.token = 'off'
    keep()
  }

  function remember(level) {
    turn = turn.then(() => post({ remember: level })).then((answer) => {
      if (!answer) return
      keep(answer.keep ? answer.visit : undefined)
    })
    return turn
  }

  /** The navigation changed the page without loading it again. */
  function page(next) {
    info = next || null
    seen()
  }

  function nameOf(element) {
    const track = element.closest('[data-track]')
    if (track && track.dataset.track) return track.dataset.track
    const open = !info.path
    const href = element.getAttribute('href')
    if (href && element.href) {
      const url = new URL(element.href, location.href)
      if (!/^https?:$/.test(url.protocol)) return open ? url.protocol + url.pathname : url.protocol
      if (url.origin !== location.origin) return open ? url.host + url.pathname : url.host
      if (open && url.pathname !== location.pathname) return url.pathname
    }
    if (element.id) return '#' + element.id
    return open ? textOf(element) : undefined
  }

  function textOf(element) {
    const text = element.innerText || element.value || element.getAttribute('aria-label') || ''
    return text.trim().slice(0, 80) || undefined
  }

  document.addEventListener(
    'click',
    (event) => {
      if (!on || !info || !(event.target instanceof Element)) return
      const element = event.target.closest(
        '[data-track],a[href],button,[role="button"],input[type="submit"],input[type="button"]',
      )
      if (!element) return
      const name = nameOf(element)
      if (!name) return
      const click = {
        name,
        path: info.path || location.pathname,
        text: info.path ? undefined : textOf(element),
      }
      const body = new Blob([JSON.stringify({ click, visit: api.token })], { type: 'application/json' })
      // It leaves even if the click takes the visitor to another page.
      if (!navigator.sendBeacon || !navigator.sendBeacon(ROUTE, body)) post({ click })
    },
    true,
  )

  // After the page's own code: if it sends the form itself, it is not a plain one.
  window.addEventListener('submit', (event) => {
    const form = event.target
    if (event.defaultPrevented || !api.token || !(form instanceof HTMLFormElement)) return
    const by = (name) =>
      (event.submitter && event.submitter.getAttribute('form' + name)) || form.getAttribute(name) || ''
    if (by('method').toLowerCase() !== 'post') return
    if (by('enctype') && by('enctype') !== 'application/x-www-form-urlencoded') return
    if (new URL(by('action') || location.href, document.baseURI).origin !== location.origin) return
    let field = form.querySelector('input[name="' + FIELD + '"]')
    if (!field) {
      field = document.createElement('input')
      field.type = 'hidden'
      field.name = FIELD
      form.append(field)
    }
    field.value = api.token
  })

  // Back to a page that the browser had kept whole.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) seen()
  })

  if (info && info.auto) start()
  return api
}

const api = (window.__wabotVisit ??= create())

export const startVisits = () => api.start()
export const stopVisits = () => api.stop()
export const rememberVisitor = (level) => api.remember(level)
export const visitHeaders = () => (api.token ? { 'X-Wabot-Visit': api.token } : {})
`

/** Changes with the script, so browsers can keep it for as long as they want. */
export const VISIT_SCRIPT_URL = `${VISIT_ROUTE}.js?v=${createHash('sha1')
  .update(VISIT_SCRIPT)
  .digest('base64url')
  .slice(0, 10)}`
