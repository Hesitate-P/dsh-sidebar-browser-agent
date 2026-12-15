/**
 * Browser-half regression suite.
 *
 * client.js runs in a vm with mocked browser globals. The guest scripts for
 * read/click/type/scroll/wait are executed against a fake DOM guest context
 * behind a mocked native `<webview>`, so their real behaviour is exercised;
 * the bridge transport is mocked in memory.
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const source = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf8')
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

let failures = 0
function check(name, condition, detail) {
  if (condition) console.log(`PASS ${name}`)
  else {
    failures += 1
    console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
  }
}

check('client version matches package', source.includes(`PLUGIN_VERSION = '${packageJson.version}'`), packageJson.version)

// ---------------------------------------------------------------------------
// Fake guest DOM
// ---------------------------------------------------------------------------

class FakeElement {
  constructor(tag, { attrs = {}, rect = { x: 0, y: 0, width: 100, height: 20 }, text = '', style = {} } = {}) {
    this.tagName = tag.toUpperCase()
    this.attributes = { ...attrs }
    this.rect = rect
    this.innerText = text
    this.textContent = text
    this.children = []
    this.parentElement = null
    this.isContentEditable = this.attributes.contenteditable === 'true'
    this.disabled = this.attributes.disabled === 'true'
    this.events = []
    this.scrolledInto = false
    this.focused = false
    this.style = { ...style }
  }

  getRootNode() {
    return this.ownerDocument ?? guestContext.document
  }

  get id() {
    return this.attributes.id ?? ''
  }

  get value() {
    return this.attributes.value ?? ''
  }

  set value(next) {
    this.attributes.value = String(next)
  }

  get href() {
    return this.attributes.href ?? ''
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null
  }

  setAttribute(name, value) {
    this.attributes[name] = value
  }

  getBoundingClientRect() {
    const { x, y, width, height } = this.rect
    return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height }
  }

  scrollIntoView() {
    this.scrolledInto = true
  }

  focus() {
    this.focused = true
    guest.activeElement = this
  }

  dispatchEvent(event) {
    this.events.push(event.type)
    return true
  }

  append(child) {
    child.parentElement = this
    this.children.push(child)
  }
}

class FakeInputElement extends FakeElement {
  get value() {
    return this.attributes.value ?? ''
  }

  set value(next) {
    this.attributes.value = String(next)
  }
}

class FakeTextAreaElement extends FakeInputElement {}

class FakeAnchorElement extends FakeElement {
  get href() {
    return this.attributes.href ?? ''
  }
}

const guest = { activeElement: null, scrollX: 0, scrollY: 0, scrollHeight: 2400 }

const body = new FakeElement('body', { rect: { x: 0, y: 0, width: 1280, height: 800 } })
body.innerText = 'Welcome to Test Page\nThis page demonstrates the native sidebar browser agent.\nSubmit answer\nMore information'

const heading = new FakeElement('h1', { rect: { x: 24, y: 24, width: 400, height: 40 }, text: 'Welcome to Test Page' })
const button = new FakeElement('button', { attrs: { type: 'button' }, rect: { x: 100, y: 200, width: 160, height: 40 }, text: 'Submit answer' })
const link = new FakeAnchorElement('a', { attrs: { href: 'https://example.org/more' }, rect: { x: 300, y: 100, width: 180, height: 24 }, text: 'More information' })
const input = new FakeInputElement('input', { attrs: { id: 'q', type: 'text', placeholder: 'Search' }, rect: { x: 24, y: 300, width: 320, height: 32 } })
const card = new FakeElement('div', { attrs: { onclick: 'return false' }, rect: { x: 24, y: 400, width: 420, height: 120 }, text: 'Card with click handler' })

for (const child of [heading, button, link, input, card]) body.append(child)

const documentElement = new FakeElement('html', { rect: { x: 0, y: 0, width: 1280, height: 2400 } })
documentElement.outerHTML = '<html><body><h1>Welcome to Test Page</h1><button>Submit answer</button><a href="https://example.org/more">More information</a><input id="q" placeholder="Search"><div onclick="return false">Card with click handler</div></body></html>'
documentElement.scrollHeight = 2400
documentElement.append(body)

/** Parse the small selector vocabulary the guest scripts use. */
function matches(el, compound) {
  const match = /^([a-z0-9-]*)(?:#([A-Za-z0-9_-]+))?((?:\[[^\]]*\])*)$/.exec(compound.trim())
  if (match === null) return false
  const [, tag, id, attributePart] = match
  if (tag !== '' && el.tagName !== tag.toUpperCase()) return false
  if (id !== undefined && el.id !== id) return false
  for (const attrMatch of attributePart.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)) {
    const name = attrMatch[1]
    const expected = attrMatch[2]
    const actual = el.getAttribute(name)
    if (actual === null) return false
    if (expected !== undefined && actual !== expected) return false
  }
  return true
}

function queryAll(root, selector) {
  const results = []
  if (selector === '*') {
    const visitAll = (element) => {
      for (const child of element.children) {
        results.push(child)
        visitAll(child)
      }
    }
    visitAll(root)
    return results
  }
  const parts = selector.split(',').map((part) => part.trim())
  const visit = (element) => {
    for (const child of element.children) {
      visit(child)
      for (const compound of parts) {
        if (matches(child, compound)) {
          results.push(child)
          break
        }
      }
    }
  }
  visit(root)
  return results
}

/**
 * Give a host element an open shadow root the way a web component does: the root exposes
 * querySelector(All), and every element inside it reports the root from getRootNode().
 */
function attachShadow(host, children, ownerDocument = guestContext.document) {
  const shadow = {
    host,
    children,
    querySelector(selector) {
      return queryAll(shadow, selector)[0] ?? null
    },
    querySelectorAll(selector) {
      return selector === '*' ? queryAll(shadow, '') : queryAll(shadow, selector)
    },
  }
  const tagSubtree = (node) => {
    node.getRootNode = () => shadow
    node.ownerDocument = ownerDocument
    for (const child of node.children ?? []) tagSubtree(child)
  }
  for (const child of children) tagSubtree(child)
  host.shadowRoot = shadow
  return shadow
}

/** Give a same-origin iframe a document with the given body children. */
function attachFrameDocument(frame, children) {
  const frameBody = new FakeElement('body', { rect: { x: 0, y: 0, width: 640, height: 480 } })
  for (const child of children) frameBody.append(child)
  const doc = {
    body: frameBody,
    defaultView: { frameElement: frame, getComputedStyle: guestContext.getComputedStyle },
    querySelector(selector) {
      if (selector === 'body') return frameBody
      return queryAll(frameBody, selector)[0] ?? null
    },
    querySelectorAll(selector) {
      if (selector === 'body') return [frameBody]
      if (selector === '*') return [frameBody, ...queryAll(frameBody, '')]
      return queryAll(frameBody, selector)
    },
  }
  const tagDoc = (node) => {
    if (!node.ownerDocument) node.ownerDocument = doc
    for (const child of node.children ?? []) tagDoc(child)
  }
  frameBody.ownerDocument = doc
  for (const child of children) tagDoc(child)
  if (!frame.ownerDocument) frame.ownerDocument = guestContext.document
  frame.contentDocument = doc
  return doc
}

const bridgeMock = { upload: Buffer.from('upload-bridge-bytes'), download: Buffer.from('download-bridge-bytes'), sink: [], done: null }

const guestContext = {
  window: null,
  document: {
    title: 'Test Page',
    readyState: 'complete',
    body,
    documentElement,
    activeElement: null,
    querySelector(selector) {
      if (selector === 'body') return body
      const found = queryAll({ children: [documentElement] }, selector)
      return found.length > 0 ? found[0] : null
    },
    querySelectorAll(selector) {
      if (selector === 'body') return [body]
      const found = queryAll({ children: [documentElement] }, selector)
      return found.length > 0 ? found : queryAll(body, selector)
    },
    createRange() {
      return {
        selectNodeContents(element) {
          this.element = element
          this.offset = null
        },
        collapse(toStart) {
          this.offset = toStart ? 0 : this.element.textContent.length
        },
      }
    },
    execCommand(command, _showUi, value) {
      guest.commands = guest.commands ?? []
      guest.commands.push({ command, value })
      const range = guest.selection
      if (command === 'insertText' && range?.element?.isContentEditable) {
        const element = range.element
        const text = element.textContent
        element.textContent = range.offset === null
          ? value
          : text.slice(0, range.offset) + value + text.slice(range.offset)
        element.innerText = element.textContent
      }
      return true
    },
    elementFromPoint(x, y) {
      for (const child of body.children) {
        const rect = child.getBoundingClientRect()
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return child
      }
      return null
    },
  },
  location: { href: 'https://example.test/page' },
  innerWidth: 1280,
  innerHeight: 800,
  get scrollX() {
    return guest.scrollX
  },
  get scrollY() {
    return guest.scrollY
  },
  scrollBy(options) {
    guest.scrollX += Number(options.left ?? 0)
    guest.scrollY += Number(options.top ?? 0)
  },
  getComputedStyle(target) {
    return { display: 'block', visibility: 'visible', opacity: '1', ...(target && target.style ? target.style : {}) }
  },
  getSelection() {
    return {
      removeAllRanges() { guest.selection = null },
      addRange(range) { guest.selection = range },
    }
  },
  performance: { now: () => Date.now() },
  CSS: { escape: (value) => String(value) },
  Blob: class FakeBlob {
    constructor(parts, options) {
      this.parts = parts
      this.type = (options && options.type) || ''
      this.size = parts.reduce((total, part) => total + (part.byteLength || part.length || 0), 0)
    }
  },
  File: class FakeFile {
    constructor(parts, name, options) {
      this.parts = parts
      this.name = name
      this.type = (options && options.type) || ''
      this.size = parts.reduce((total, part) => total + (part.byteLength || part.length || 0), 0)
    }
  },
  DataTransfer: class FakeDataTransfer {
    constructor() {
      this._files = []
      this._data = {}
      this.items = { add: (file) => { this._files.push(file) } }
    }
    get files() { return this._files }
    setData(type, value) { this._data[type] = String(value) }
    getData(type) { return this._data[type] || '' }
  },
  FileReader: class FakeFileReader {
    readAsDataURL(blob) {
      this.result = 'data:' + (blob.type || 'application/octet-stream') + ';base64,' + (blob.base64 || '')
      setTimeout(() => { if (typeof this.onload === 'function') this.onload() }, 0)
    }
  },
  atob: (value) => Buffer.from(String(value), 'base64').toString('binary'),
  fetch: async (url, init = {}) => {
    const target = String(url)
    if (target.includes('/sink?')) {
      if (target.includes('done=1')) {
        bridgeMock.done = JSON.parse(String(init.body || '{}'))
        return {
          ok: true,
          status: 200,
          async json() { return { ok: true, path: '/tmp/downloads/from-bridge.txt', name: 'from-bridge.txt', bytes: bridgeMock.download.length } },
        }
      }
      bridgeMock.sink.push(Number(init.body?.size || 0))
      return { ok: true, status: 200, async json() { return { ok: true } } }
    }
    if (target.includes('/source?')) {
      const bytes = bridgeMock.upload
      return {
        ok: true,
        status: 200,
        headers: { get(name) { return name.toLowerCase() === 'content-type' ? 'text/plain' : null } },
        body: {
          getReader() {
            let sent = false
            return {
              async read() {
                if (sent) return { done: true, value: undefined }
                sent = true
                return { done: false, value: new Uint8Array(bytes) }
              },
            }
          },
        },
        async blob() { return { size: bytes.length, type: 'text/plain', byteLength: bytes.length, base64: bytes.toString('base64') } },
      }
    }
    const match = /^data:([^;]+);base64,(.*)$/.exec(target)
    if (match === null) throw new Error('network mock blocked this URL')
    const bytes = Buffer.from(match[2], 'base64')
    return {
      ok: true,
      status: 200,
      headers: {
        get(name) {
          const key = String(name).toLowerCase()
          if (key === 'content-type') return match[1]
          if (key === 'content-length') return String(bytes.length)
          if (key === 'content-disposition') return 'attachment; filename="hi.txt"'
          return null
        },
      },
      body: {
        getReader() {
          let sent = false
          return {
            async read() {
              if (sent) return { done: true, value: undefined }
              sent = true
              return { done: false, value: new Uint8Array(bytes) }
            },
          }
        },
      },
      async blob() { return { size: bytes.length, type: match[1], byteLength: bytes.length, base64: match[2] } },
    }
  },
  Event: class FakeEvent {
    constructor(type, init) {
      this.type = type
      this.bubbles = Boolean(init?.bubbles)
    }
  },
  AbortController,
  HTMLInputElement: FakeInputElement,
  HTMLTextAreaElement: FakeTextAreaElement,
  Element: FakeElement,
  setTimeout,
  clearTimeout,
  console,
  Math,
  Number,
  String,
  JSON,
  Object,
  Array,
  Promise,
}
guestContext.window = guestContext
const guestVm = vm.createContext(guestContext)

/** Execute a guest script in the fake DOM context and await async results. */
async function guestEval(sourceText) {
  const result = vm.runInContext(sourceText, guestVm, { filename: 'guest-script.js' })
  return await result
}

// ---------------------------------------------------------------------------
// Fake native webview + screenshots
// ---------------------------------------------------------------------------

const inputEvents = []

function makeImage(width, height, dataUrl = 'data:image/png;base64,QUJD') {
  return {
    getSize: () => ({ width, height }),
    resize: ({ width: nextWidth }) => makeImage(nextWidth, Math.max(1, Math.round((height * nextWidth) / width)), dataUrl),
    toDataURL: () => dataUrl,
  }
}

// Main-frame events of the guest survive a document replacement, so navigation evidence comes from
// them; a fake guest needs the same event surface the real Electron webview has.
const guestFrameEvents = new EventTarget()

const webview = {
  dataset: { sidebarBrowserFrame: 'webview' },
  addEventListener: guestFrameEvents.addEventListener.bind(guestFrameEvents),
  removeEventListener: guestFrameEvents.removeEventListener.bind(guestFrameEvents),
  focused: false,
  url: 'https://example.test/page',
  title: 'Test Page',
  loadUrlCalls: [],
  reloadCalls: 0,
  zoomFactor: 1,
  captureCalls: [],
  style: {},
  backCalls: 0,
  forwardCalls: 0,
  canBack: false,
  canForward: false,
  canGoBack() { return this.canBack === true },
  canGoForward() { return this.canForward === true },
  goBack() {
    this.backCalls += 1
    guestFrameEvents.dispatchEvent(Object.assign(new Event('did-navigate-in-page'), { url: this.getURL(), isMainFrame: true }))
  },
  goForward() {
    this.forwardCalls += 1
    guestFrameEvents.dispatchEvent(Object.assign(new Event('did-navigate-in-page'), { url: this.getURL(), isMainFrame: true }))
  },
  async executeJavaScript(sourceText) {
    return await guestEval(sourceText)
  },
  sendInputEvent(event) {
    inputEvents.push(event)
  },
  async capturePage(rect) {
    this.captureCalls.push(rect === undefined ? null : rect)
    return makeImage(1024, 768)
  },
  getZoomFactor() {
    return this.zoomFactor
  },
  setZoomFactor(next) {
    this.zoomFactor = next
  },
  getBoundingClientRect() {
    return { x: 0, y: 0, width: 1024, height: 768, left: 0, top: 0, right: 1024, bottom: 768 }
  },
  getURL() {
    return this.url
  },
  getTitle() {
    return this.title
  },
  isLoading() {
    return false
  },
  focus() {
    this.focused = true
  },
  async loadURL(url) {
    this.loadUrlCalls.push(url)
  },
  reload() {
    this.reloadCalls += 1
  },
}

const titleWrapper = { querySelector: () => null }
const bodyWrapper = { querySelector: (selector) => (selector.startsWith('webview') ? webview : null) }
const sessionRoot = {
  dataset: { sidebarRightSession: 'session-1' },
  querySelectorAll: (selector) => (selector.includes('data-sidebar-right-tab') ? [titleWrapper, bodyWrapper] : []),
}
// The sessions that currently own a right-sidebar surface. Delegation tests
// remove the root so a background caller must fall back to its ancestor.
const surfaceRoots = [sessionRoot]
const documentMock = {
  baseURI: 'http://127.0.0.1:58087/',
  querySelectorAll(selector) {
    if (selector === '[data-sidebar-right-session]') return [...surfaceRoots]
    if (selector === 'webview') return [webview]
    if (selector === '[data-sidebar-right-tab]') return [titleWrapper, bodyWrapper]
    return []
  },
  querySelector() {
    return null
  },
}

// ---------------------------------------------------------------------------
// Mocked transport + sidebar service
// ---------------------------------------------------------------------------

const reports = []
const results = []
const polls = []
let pendingPoll = null
const queue = []

function jsonResponse(payload) {
  return { ok: true, status: 200, json: async () => payload }
}

async function mockFetch(url, init = {}) {
  const parsed = new URL(String(url))
  if (parsed.pathname.endsWith('/report')) {
    reports.push(JSON.parse(init.body))
    return jsonResponse({ ok: true })
  }
  if (parsed.pathname.endsWith('/result')) {
    results.push(JSON.parse(init.body))
    return jsonResponse({ ok: true })
  }
  if (parsed.pathname.endsWith('/poll')) {
    polls.push({ session: parsed.searchParams.get('session') })
    if (queue.length > 0) return jsonResponse({ commands: [queue.shift()] })
    return await new Promise((resolve) => {
      pendingPoll = resolve
    })
  }
  throw new Error(`unexpected fetch ${parsed.pathname}`)
}

function deliver(command) {
  if (pendingPoll !== null) {
    const resolve = pendingPoll
    pendingPoll = null
    resolve(jsonResponse({ commands: [command] }))
    return
  }
  queue.push(command)
}

function createSidebarMock() {
  const sessions = new Map()
  let mounted = 'session-1'
  let sequence = 0
  let activeId
  return {
    mounted: { getSnapshot: () => mounted },
    openTabs: { getSnapshot: () => [...sessions.values()].flat().map((tab) => ({ ...tab })) },
    lastOpenTab: undefined,
    openTab(kind, options = {}) {
      if (kind !== 'browser') throw new Error(`no tab type registered for kind ${kind}`)
      this.lastOpenTab = options
      const sessionId = mounted
      const current = sessions.get(sessionId) ?? []
      const kept = options.replaceTab === undefined ? current : current.filter((tab) => tab.tabId !== options.replaceTab)
      sequence += 1
      const tab = { sessionId, tabId: `tab-${sequence}`, kind, contentId: `content-${sequence}`, url: options.params?.url }
      sessions.set(sessionId, [...kept, tab])
      activeId = tab.tabId
    },
    focus(tabId) {
      activeId = tabId
    },
    close(tabId) {
      // Like the real sidebar, the public close acts on the conversation on screen only.
      const tabs = sessions.get(mounted)
      if (tabs !== undefined) sessions.set(mounted, tabs.filter((tab) => tab.tabId !== tabId))
    },
    active() {
      const tabs = sessions.get(mounted) ?? []
      const tab = tabs.find((candidate) => candidate.tabId === activeId)
      return tab === undefined ? undefined : { id: tab.tabId, kind: tab.kind }
    },
    expanded: false,
    fullscreen: false,
    isExpanded() {
      return this.expanded
    },
    toggleExpanded() {
      this.expanded = !this.expanded
    },
    isFullscreen() {
      return this.fullscreen
    },
    enterFullscreen() {
      this.fullscreen = true
      this.expanded = true
    },
    exitFullscreen() {
      this.fullscreen = false
    },
    setMounted(next) {
      mounted = next
    },
    seedBrowserTab(sessionId = 'session-1') {
      sequence += 1
      const tab = { sessionId, tabId: `tab-${sequence}`, kind: 'browser', contentId: `content-${sequence}`, url: 'https://example.test/page' }
      sessions.set(sessionId, [...(sessions.get(sessionId) ?? []), tab])
      activeId = tab.tabId
      return tab
    },
  }
}

// ---------------------------------------------------------------------------
// Load client.js
// ---------------------------------------------------------------------------

const sidebar = createSidebarMock()
const tab = sidebar.seedBrowserTab()

let captured
const sandbox = {
  window: { __ModuleLoader__: { load(payload) { captured = payload } } },
  document: documentMock,
  location: { href: 'http://127.0.0.1:58087/' },
  crypto: globalThis.crypto,
  fetch: mockFetch,
  URL,
  AbortController,
  setTimeout,
  clearTimeout,
  console,
  Math,
  Date,
  Error,
  String,
  Set,
  Map,
  Promise,
  queueMicrotask,
  encodeURIComponent,
  CSS: { escape: (value) => String(value) },
  dshDesktop: { browser: {} },
  __DSH_BOOT__: { release: { version: '0.2.2-rc.1', commit: 'c59d10a' } },
}
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'client.js' })

check('module registered', captured !== undefined && captured.id === 'dsh-sidebar-browser-agent')

/** Minimal React stand-in: enough to render the configuration page once. */
const mockReact = {
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children }
  },
  useState(initial) {
    const value = typeof initial === 'function' ? initial() : initial
    return [value, () => {}]
  },
  useEffect() {},
}

const moduleExports = captured.factory((name) => {
  if (name === 'react') return mockReact
  throw new Error(`unexpected require(${name})`)
})

const waitFor = async (predicate, timeout = 3000) => {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeout) return false
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return true
}

async function send(command) {
  const before = results.length
  deliver(command)
  if (!(await waitFor(() => results.length > before))) throw new Error(`no result for ${command.action}`)
  return results[results.length - 1]
}

async function main() {
  const disposers = []
  const slotRegistrations = []
  const localeRegistrations = []
  const fakeConfigForms = {
    get: () => ({
      getSnapshot: () => ({
        status: 'ready',
        writable: true,
        revision: 1,
        value: { allowEval: true, allowNativeInput: true, allowedHosts: ['example.test'] },
      }),
    }),
  }
  moduleExports.apply({
    sidebarRight: sidebar,
    get: (name) => (name === 'configForms' ? fakeConfigForms : undefined),
    effect(callback) {
      disposers.push(callback())
      return () => {}
    },
    slots: {
      inject(_name, callback) {
        return callback()
      },
      register(options, component) {
        slotRegistrations.push({ options, component })
        return () => {}
      },
    },
    locale: {
      register(ns, dicts) {
        localeRegistrations.push({ ns, dicts })
        return () => {}
      },
    },
  })
  const stopBridge = disposers[0]

  check('bridge started', typeof stopBridge === 'function' && disposers.length === 3, disposers.length)
  await waitFor(() => reports.length > 0)
  check('started report carries carrier', reports[0]?.status === 'started' && reports[0]?.carrier === 'electron-webview', reports[0])
  await waitFor(() => pendingPoll !== null)

  // --- status diagnostics ---
  const status = await send({ id: 's1', action: 'status', sessionId: 'session-1' })
  const note = status.value?.note ?? ''
  const match = note.match(/checks=(\{.*\})\.$/)
  let checks = null
  try {
    checks = match === null ? null : JSON.parse(match[1])
  } catch {
    checks = null
  }
  check('status carries checks JSON', checks !== null, note)
  check('status checks plugin version', checks?.plugin === packageJson.version, checks)
  check('status checks harness release', checks?.harness === '0.2.2-rc.1' && checks?.commit === 'c59d10a', checks)
  check('status checks carrier + surface', checks?.carrier === 'electron-webview' && checks?.native === true && checks?.surface === true && checks?.webview === true, checks)
  check('status checks native API', Array.isArray(checks?.api)
    && ['executeJavaScript', 'capturePage', 'sendInputEvent', 'loadURL', 'reload', 'getURL', 'getTitle'].every((name) => checks.api.includes(name)), checks?.api)
  check('status checks guest URL', checks?.guestUrl === 'https://example.test/page' && checks?.guestLoading === false, checks)
  check('status checks config form', checks?.configForm === 'ready', checks?.configForm)

  // --- configuration page: locale, slot registration and rendering ---
  const localeEntry = localeRegistrations.find((entry) => entry.ns === 'sidebarBrowserAgent')
  check('config locale registered', localeEntry !== undefined && localeEntry.dicts.en !== undefined && localeEntry.dicts.zh !== undefined, localeRegistrations.map((entry) => entry.ns))
  check('config locale carries the hero copy',
    localeEntry.dicts.en['config.heroTitle'] !== undefined && localeEntry.dicts.zh['config.heroTitle'] !== undefined
    && localeEntry.dicts.en['config.heroSubtitle'] !== undefined && localeEntry.dicts.zh['config.heroSubtitle'] !== undefined,
    Object.keys(localeEntry.dicts.en).filter((key) => key.startsWith('config.hero')))
  const slotEntry = slotRegistrations.find((entry) => entry.options?.name === 'plugins.row.config')
  check('row config slot registered', slotEntry !== undefined
    && slotEntry.options.key === 'dsh-sidebar-browser-agent#sidebar-browser-agent'
    && slotEntry.options.locale === 'sidebarBrowserAgent', slotEntry?.options)
  const configPage = slotEntry?.component
  check('config summary renders', configPage({ view: 'summary', t: (key) => key }) === 'config.summary', configPage?.name)

  const testHook = moduleExports.__test
  check('config helpers exported', testHook !== undefined && typeof testHook.configOps === 'function', Object.keys(moduleExports))
  check('hosts text round-trip', testHook.hostsToText(['example.com', 'localhost:8765']) === 'example.com\nlocalhost:8765'
    && JSON.stringify(testHook.textToHosts('example.com, LocalHost:8765\n\nexample.com')) === JSON.stringify(['example.com', 'localhost:8765']), testHook.textToHosts('example.com, LocalHost:8765\n\nexample.com'))
  const ops = testHook.configOps(
    { allowEval: true, allowNativeInput: true, hostsText: 'example.com\nlocalhost:8765' },
    { allowEval: true, allowNativeInput: true, allowedHosts: ['example.com'] },
  )
  check('config ops describe changes', JSON.stringify(ops) === JSON.stringify([
    { op: 'set', path: ['allowedHosts'], value: ['example.com', 'localhost:8765'] },
  ]), JSON.stringify(ops))
  const pageTree = configPage({ view: 'page', t: (key) => key, form: { state: fakeConfigForms.get().getSnapshot(), mutate: async () => true } })
  const flatten = (input, found = []) => {
    if (input === null || input === undefined || typeof input !== 'object') return found
    if (typeof input.type === 'function') {
      flatten(input.type(input.props ?? {}), found)
      return found
    }
    found.push(input)
    for (const child of input.children ?? []) flatten(child, found)
    return found
  }
  const pageNodes = flatten(pageTree)
  const checkboxes = pageNodes.filter((node) => node.type === 'input' && node.props.type === 'checkbox')
  check('config page renders heading and switches',
    pageNodes.some((node) => node.type === 'h3' && node.children?.[0] === 'config.heading')
    && checkboxes.length === 4
    && pageNodes.some((node) => node.type === 'textarea'), pageNodes.map((node) => node.type).join(','))
  // The delegation switch is the last one, and opt-in: off on a default config.
  const delegationSwitch = checkboxes[checkboxes.length - 1]
  check('delegation access switch is off unless it was turned on', delegationSwitch.props.checked === false,
    delegationSwitch.props.checked)

  // --- official settings-form projection ---
  check('official form flag is reported', testHook.usesOfficialForm === false, testHook.usesOfficialForm)
  const readyModel = testHook.settingsFormState({ status: 'ready', writable: true, value: {} }, true, false, false)
  check('settings form state projects a dirty editable form',
    readyModel.available === true && readyModel.writable === true && readyModel.dirty === true
    && readyModel.invalid === false && readyModel.saving === false && readyModel.failed === false, JSON.stringify(readyModel))
  const cleanModel = testHook.settingsFormState({ status: 'ready', writable: true, value: {} }, false, true, true)
  check('settings form state projects saving and failure',
    cleanModel.dirty === false && cleanModel.saving === true && cleanModel.failed === true, JSON.stringify(cleanModel))
  const readOnlyModel = testHook.settingsFormState({ status: 'ready', writable: false, value: {} }, false, false, false)
  check('settings form state projects read-only', readOnlyModel.writable === false && readOnlyModel.available === true, JSON.stringify(readOnlyModel))
  const unavailableModel = testHook.settingsFormState({ status: 'loading' }, false, false, false)
  check('settings form state projects unavailable', unavailableModel.available === false && unavailableModel.dirty === false && unavailableModel.writable === false, JSON.stringify(unavailableModel))

  // --- tab management ---
  const open = await send({ id: 'o1', action: 'open', sessionId: 'session-1', url: 'https://example.test/new' })
  check('open result', open.ok === true && open.value.tabId === 'tab-2' && open.value.url === 'https://example.test/new', open.value)

  const splitOpen = await send({ id: 'o1s', action: 'open', sessionId: 'session-1', url: 'https://split.example.test/new', split: true })
  check('open split prefers a new pane', splitOpen.ok === true && sidebar.lastOpenTab?.preferNewPane === true, JSON.stringify(sidebar.lastOpenTab))
  const splitClosed = await send({ id: 'o1c', action: 'close', sessionId: 'session-1', tabId: splitOpen.value.tabId })
  check('split tab closes cleanly', splitClosed.ok === true, JSON.stringify(splitClosed.value))

  const listed = await send({ id: 'l1', action: 'list', sessionId: 'session-1' })
  check('list carries native facts', listed.ok === true && listed.value.tabs.length === 2 && listed.value.tabs.every((entry) => entry.url === 'https://example.test/page'), JSON.stringify(listed.value))

  const navigate = await send({ id: 'n1', action: 'navigate', sessionId: 'session-1', tabId: tab.tabId, url: 'https://example.org/next' })
  check('navigate native', navigate.ok === true && webview.loadUrlCalls.includes('https://example.org/next'), navigate.value)
  const loaded = await send({ id: 'r1', action: 'reload', sessionId: 'session-1', tabId: tab.tabId })
  check('reload native', loaded.ok === true && webview.reloadCalls === 1, loaded.value)

  // --- page actions ---
  const text = await send({ id: 'p1', action: 'read', sessionId: 'session-1', tabId: tab.tabId, mode: 'text' })
  check('read text', text.ok === true && text.value.text.includes('Welcome to Test Page') && text.value.title === 'Test Page', text.value)

  const interactive = await send({ id: 'p2', action: 'read', sessionId: 'session-1', tabId: tab.tabId, mode: 'interactive' })
  const labels = (interactive.value?.elements ?? []).map((element) => element.label)
  check('read interactive', interactive.ok === true && labels.includes('Submit answer') && labels.includes('More information'), labels)

  inputEvents.length = 0
  const click = await send({ id: 'p3', action: 'click', sessionId: 'session-1', tabId: tab.tabId, contains: 'Submit answer' })
  check('click native input', click.ok === true && click.value.target.tag === 'button'
    && inputEvents.some((event) => event.type === 'mouseDown' && event.x === 180 && event.y === 220), JSON.stringify(inputEvents))

  inputEvents.length = 0
  const type = await send({ id: 'p4', action: 'type', sessionId: 'session-1', tabId: tab.tabId, selector: '#q', text: 'hello world', clear: true, submit: true })
  check('type writes value', type.ok === true && type.value.typed === 11 && input.value === 'hello world'
    && input.events.includes('input') && input.events.includes('change'), `${input.value} ${JSON.stringify(input.events)}`)
  check('type submits with Enter', inputEvents.some((event) => event.keyCode === 'Enter'), JSON.stringify(inputEvents))

  const editor = new FakeElement('div', {
    attrs: { id: 'editor', contenteditable: 'true' },
    text: 'existing text',
  })
  body.append(editor)
  try {
    const append = await send({ id: 'p4-append', action: 'type', sessionId: 'session-1', tabId: tab.tabId, selector: '#editor', text: ' plus more', clear: false })
    check('fill with clear:false appends to a contenteditable field',
      append.ok === true && editor.textContent === 'existing text plus more', editor.textContent)
  } finally {
    guest.selection = null
    body.children.pop()
  }

  inputEvents.length = 0
  const press = await send({ id: 'p5', action: 'press', sessionId: 'session-1', tabId: tab.tabId, key: 'Tab' })
  check('press native key', press.ok === true && press.value.key === 'Tab' && inputEvents.some((event) => event.keyCode === 'Tab'), JSON.stringify(inputEvents))

  const beforeScroll = guest.scrollY
  const scroll = await send({ id: 'p6', action: 'scroll', sessionId: 'session-1', tabId: tab.tabId, dy: 400 })
  check('scroll', scroll.ok === true && scroll.value.scrollY === beforeScroll + 400 && scroll.value.scrollHeight === 2400, scroll.value)

  const waited = await send({ id: 'p7', action: 'wait', sessionId: 'session-1', tabId: tab.tabId, selector: 'button' })
  check('wait matched', waited.ok === true && waited.value.matched === true, waited.value)

  const evaluated = await send({ id: 'p8', action: 'eval', sessionId: 'session-1', tabId: tab.tabId, code: 'document.querySelector("#q").value' })
  check('eval returns JSON text', evaluated.ok === true && evaluated.value.result === '"hello world"', evaluated.value)

  const shot = await send({ id: 'p9', action: 'screenshot', sessionId: 'session-1', tabId: tab.tabId })
  check('screenshot payload', shot.ok === true && shot.value.mediaType === 'image/png' && shot.value.width === 1024
    && typeof shot.value.base64 === 'string' && shot.value.base64.length > 0, JSON.stringify({ ...shot.value, base64: '…' }))

  // --- snapshot / refs / extended page actions ---
  const snap = await send({ id: 's1', action: 'snapshot', sessionId: 'session-1', tabId: tab.tabId })
  const snapText = String(snap.value.text ?? '')
  const buttonRefMatch = /\[(e\d+)\] button "Submit answer"/.exec(snapText)
  check('snapshot returns semantic refs', snap.ok === true && snap.value.generation === 1 && snapText.includes('heading') && snapText.includes('link') && buttonRefMatch !== null, snapText.slice(0, 500))
  const helpTurn = await send({ id: 's2', action: 'help', sessionId: 'session-1' })
  check('help returns the workflow', helpTurn.ok === true && String(helpTurn.value.help).includes('snapshot'), JSON.stringify(helpTurn.value).slice(0, 200))
  const beforeClick = inputEvents.length
  const refClick = await send({ id: 's3', action: 'click', sessionId: 'session-1', tabId: tab.tabId, ref: buttonRefMatch[1] })
  check('ref click uses native mouse', refClick.ok === true && inputEvents.length > beforeClick && refClick.value.target.tag === 'button' && refClick.value.observed !== undefined, JSON.stringify(refClick.value).slice(0, 400))
  const staleRef = await send({ id: 's4', action: 'click', sessionId: 'session-1', tabId: tab.tabId, ref: 'e999' })
  check('stale ref reports recovery', staleRef.ok === false && staleRef.error.includes('[stale-ref]'), staleRef.error)
  const noRef = await send({ id: 's4b', action: 'click', sessionId: 'session-1', tabId: tab.tabId, ref: 'nope' })
  check('bad ref format rejected', noRef.ok === false && noRef.error.includes('[bad-ref]'), noRef.error)

  const secondButton = new FakeElement('button', { attrs: { id: 'other' }, rect: { x: 20, y: 520, width: 120, height: 30 }, text: 'Other action' })
  body.append(secondButton)
  const ambiguous = await send({ id: 's5', action: 'click', sessionId: 'session-1', tabId: tab.tabId, selector: 'button' })
  check('ambiguous selector refuses silently picking', ambiguous.ok === false && ambiguous.error.includes('[ambiguous]') && ambiguous.error.includes('candidates'), ambiguous.error)
  const indexedClick = await send({ id: 's6', action: 'click', sessionId: 'session-1', tabId: tab.tabId, selector: 'button', index: 1 })
  check('explicit index resolves ambiguity', indexedClick.ok === true && indexedClick.value.target.tag === 'button', JSON.stringify(indexedClick.value).slice(0, 200))

  const beforeHover = inputEvents.length
  const hoverTurn = await send({ id: 's7', action: 'hover', sessionId: 'session-1', tabId: tab.tabId, contains: 'Submit answer' })
  const hoverEvents = inputEvents.slice(beforeHover)
  check('hover moves without pressing', hoverTurn.ok === true && hoverEvents.some((event) => event.type === 'mouseMove') && !hoverEvents.some((event) => event.type === 'mouseDown'), JSON.stringify(hoverEvents))
  const doubleTurn = await send({ id: 's7b', action: 'dblclick', sessionId: 'session-1', tabId: tab.tabId, contains: 'Submit answer' })
  check('dblclick sends clickCount 2', doubleTurn.ok === true && inputEvents.some((event) => event.type === 'mouseDown' && event.clickCount === 2), JSON.stringify(inputEvents.slice(-6)))
  const rightTurn = await send({ id: 's7c', action: 'rightClick', sessionId: 'session-1', tabId: tab.tabId, contains: 'More information' })
  check('rightClick uses the right button', rightTurn.ok === true && inputEvents.some((event) => event.type === 'mouseDown' && event.button === 'right'), JSON.stringify(inputEvents.slice(-6)))

  const comboPress = await send({ id: 's8', action: 'press', sessionId: 'session-1', tabId: tab.tabId, keys: ['Meta+A', 'Backspace'] })
  const comboEvents = inputEvents.slice(-8)
  check('key combos carry modifiers', comboPress.ok === true && comboEvents.some((event) => event.type === 'keyDown' && Array.isArray(event.modifiers) && event.modifiers.includes('meta')), JSON.stringify(comboEvents))
  const keyboardType = await send({ id: 's9', action: 'type', sessionId: 'session-1', tabId: tab.tabId, selector: '#q', text: 'ab', inputMode: 'keyboard', clear: false })
  check('keyboard typing emits key events', keyboardType.ok === true && keyboardType.value.inputMode === 'keyboard' && inputEvents.some((event) => event.type === 'char' && event.keyCode === 'a'), JSON.stringify(inputEvents.slice(-10)))

  const stateRead = await send({ id: 's10', action: 'read', sessionId: 'session-1', tabId: tab.tabId, selector: '#q', mode: 'state' })
  check('element state read', stateRead.ok === true && stateRead.value.mode === 'state' && stateRead.value.enabled === true && stateRead.value.box.width === 320, JSON.stringify(stateRead.value).slice(0, 300))
  const attrsRead = await send({ id: 's11', action: 'read', sessionId: 'session-1', tabId: tab.tabId, selector: '#q', mode: 'attrs' })
  check('element attrs read', attrsRead.ok === true && attrsRead.value.attrs.id === 'q', JSON.stringify(attrsRead.value).slice(0, 200))
  const boxRead = await send({ id: 's12', action: 'read', sessionId: 'session-1', tabId: tab.tabId, selector: '#q', mode: 'box' })
  check('element box read', boxRead.ok === true && boxRead.value.box.width === 320 && boxRead.value.inViewport === true, JSON.stringify(boxRead.value).slice(0, 200))
  const scopedText = await send({ id: 's13', action: 'read', sessionId: 'session-1', tabId: tab.tabId, selector: 'body', mode: 'text' })
  check('scoped text read', scopedText.ok === true && String(scopedText.value.text).includes('Welcome'), JSON.stringify(scopedText.value).slice(0, 200))

  const fakeSelect = new FakeElement('select', { attrs: { id: 'sel' }, rect: { x: 10, y: 600, width: 200, height: 30 }, text: '' })
  fakeSelect.options = [
    { value: 'a', textContent: 'Alpha' },
    { value: 'b', textContent: 'Beta' },
  ]
  fakeSelect.selectedIndex = 0
  fakeSelect.value = 'a'
  body.append(fakeSelect)
  const selected = await send({ id: 's14', action: 'selectOption', sessionId: 'session-1', tabId: tab.tabId, selector: '#sel', value: 'b' })
  check('selectOption chooses a value', selected.ok === true && selected.value.value === 'b', JSON.stringify(selected.value).slice(0, 200))
  const fakeCheckbox = new FakeElement('input', { attrs: { id: 'agree', type: 'checkbox' }, rect: { x: 10, y: 640, width: 20, height: 20 }, text: '' })
  fakeCheckbox.checked = false
  fakeCheckbox.click = function click() { this.checked = !this.checked }
  body.append(fakeCheckbox)
  const checked = await send({ id: 's15', action: 'check', sessionId: 'session-1', tabId: tab.tabId, selector: '#agree' })
  check('check toggles a checkbox', checked.ok === true && checked.value.checked === true, JSON.stringify(checked.value).slice(0, 200))
  const fakeRadio = new FakeElement('input', { attrs: { id: 'radio', type: 'radio' }, rect: { x: 10, y: 660, width: 20, height: 20 }, text: '' })
  fakeRadio.checked = true
  fakeRadio.click = function click() { /* a selected radio cannot be unchecked by clicking */ }
  body.append(fakeRadio)
  const radioUncheck = await send({ id: 's15b', action: 'uncheck', sessionId: 'session-1', tabId: tab.tabId, selector: '#radio' })
  check('uncheck refuses a selected radio', radioUncheck.ok === false && String(radioUncheck.error).includes('cannot be unchecked'), JSON.stringify(radioUncheck).slice(0, 300))
  const cleared = await send({ id: 's16', action: 'clear', sessionId: 'session-1', tabId: tab.tabId, selector: '#q' })
  check('clear empties a field', cleared.ok === true && guest.activeElement === input && input.value === '', JSON.stringify(cleared.value).slice(0, 200))
  const focused = await send({ id: 's17', action: 'focus', sessionId: 'session-1', tabId: tab.tabId, selector: '#q' })
  check('focus targets a field', focused.ok === true && guest.activeElement === input, JSON.stringify(focused.value).slice(0, 200))
  const intoView = await send({ id: 's18', action: 'scrollIntoView', sessionId: 'session-1', tabId: tab.tabId, contains: 'More information' })
  check('scrollIntoView resolves a target', intoView.ok === true && intoView.value.target.tag === 'a', JSON.stringify(intoView.value).slice(0, 200))
  const dragTurn = await send({ id: 's19', action: 'drag', sessionId: 'session-1', tabId: tab.tabId, contains: 'Submit answer', toSelector: 'a[href]' })
  check('drag sends a mouse sequence', dragTurn.ok === true && inputEvents.some((event) => event.type === 'mouseDown') && inputEvents.some((event) => event.type === 'mouseUp'), JSON.stringify(dragTurn.value).slice(0, 200))
  const beforeRightDrag = inputEvents.length
  const rightDrag = await send({ id: 's19b', action: 'drag', sessionId: 'session-1', tabId: tab.tabId, selector: '#q', toSelector: '#other', button: 'right' })
  const rightDragEvents = inputEvents.slice(beforeRightDrag)
  check('drag accepts a right mouse button', rightDrag.ok === true && rightDrag.value.button === 'right' && rightDragEvents.some((event) => event.type === 'mouseDown' && event.button === 'right'), JSON.stringify({ value: rightDrag.value, events: rightDragEvents.slice(0, 4) }))
  const dndSource = new FakeElement('div', { attrs: { id: 'dnd-src', draggable: 'true' }, rect: { x: 10, y: 700, width: 100, height: 40 }, text: 'dnd source' })
  const dndTarget = new FakeElement('div', { attrs: { id: 'dnd-target' }, rect: { x: 140, y: 700, width: 120, height: 60 }, text: 'dnd target' })
  body.append(dndSource)
  body.append(dndTarget)
  const dndTurn = await send({ id: 's20', action: 'drag', sessionId: 'session-1', tabId: tab.tabId, selector: '#dnd-src', toSelector: '#dnd-target' })
  check('drag replays a synthetic HTML5 drop sequence',
    dndTurn.ok === true && dndSource.events.includes('dragstart') && dndTarget.events.includes('dragover') && dndTarget.events.includes('drop') && dndTurn.value.syntheticDrag === true,
    JSON.stringify({ source: dndSource.events, target: dndTarget.events, value: dndTurn.value }).slice(0, 400))
  const uploadInput = new FakeElement('input', { attrs: { id: 'file-upload', type: 'file' }, rect: { x: 10, y: 760, width: 160, height: 24 }, text: '' })
  uploadInput.files = []
  body.append(uploadInput)
  const uploadTurn = await send({ id: 'u1', action: 'upload', sessionId: 'session-1', tabId: tab.tabId, selector: '#file-upload', files: [{ name: 'a.txt', mediaType: 'text/plain', size: bridgeMock.upload.length, url: 'http://127.0.0.1:1/source?token=u' }] })
  check('upload streams a bridge source into a file input', uploadTurn.ok === true && uploadTurn.value.count === 1 && uploadTurn.value.uploadMode === 'file-input' && uploadInput.files.length === 1 && uploadInput.files[0].name === 'a.txt' && uploadInput.events.includes('change'), JSON.stringify({ value: uploadTurn.value, events: uploadInput.events }))
  const uploadDropTarget = new FakeElement('div', { attrs: { id: 'drop-upload' }, rect: { x: 10, y: 800, width: 160, height: 60 }, text: 'drop' })
  body.append(uploadDropTarget)
  const dropUpload = await send({ id: 'u2', action: 'upload', sessionId: 'session-1', tabId: tab.tabId, selector: '#drop-upload', files: [{ name: 'b.json', mediaType: 'application/json', size: 2, url: 'http://127.0.0.1:1/source?token=d' }] })
  check('upload replays a drop on a drop zone', dropUpload.ok === true && dropUpload.value.uploadMode === 'drop' && uploadDropTarget.events.includes('drop'), JSON.stringify({ value: dropUpload.value, events: uploadDropTarget.events }))

  bridgeMock.sink.length = 0
  bridgeMock.done = null
  const downloadTurn = await send({ id: 'd1', action: 'download', sessionId: 'session-1', tabId: tab.tabId, url: 'data:text/plain;base64,aGk=', sink: { url: 'http://127.0.0.1:1/sink?token=s' } })
  check('download streams the page session into the file bridge',
    downloadTurn.ok === true && downloadTurn.value.method === 'file-bridge' && downloadTurn.value.path === '/tmp/downloads/from-bridge.txt'
    && downloadTurn.value.bytes === bridgeMock.download.length && bridgeMock.sink.length > 0 && bridgeMock.done !== null && bridgeMock.done.filename === 'hi.txt',
    JSON.stringify({ value: downloadTurn.value, sink: bridgeMock.sink, done: bridgeMock.done }).slice(0, 400))
  const saveRequests = []
  sandbox.dshDesktop.fileActions = {
    save: async (request) => {
      saveRequests.push(request)
      return { status: 'saved', path: '/tmp/downloads/fallback.txt' }
    },
  }
  const fallbackDownload = await send({ id: 'd2', action: 'download', sessionId: 'session-1', tabId: tab.tabId, url: 'https://blocked.test/file.bin', sink: { url: 'http://127.0.0.1:1/sink?token=f' } })
  check('download falls back to the native URL save when page fetch is blocked', fallbackDownload.ok === true && fallbackDownload.value.method === 'native-url' && fallbackDownload.value.path === '/tmp/downloads/fallback.txt' && saveRequests.length === 1 && saveRequests[0].url === 'https://blocked.test/file.bin', JSON.stringify({ value: fallbackDownload.value, requests: saveRequests }).slice(0, 400))

  // Run the actual serialized guest functions with short deadlines.
  const transferFunction = (name) => {
    const start = source.indexOf(`    async function ${name}(arg)`)
    return source.slice(start, source.indexOf('\n    /**', start))
  }
  const guestTransfer = (name, args) => guestEval(`(${transferFunction(name)})(${JSON.stringify(args)})`)
  const transferFetch = guestContext.fetch
  const originalTimer = guestContext.setTimeout
  const originalClearTimer = guestContext.clearTimeout
  const transferTimers = new Set()
  guestContext.setTimeout = (fn, ms) => {
    const timer = setTimeout(fn, ms)
    transferTimers.add(timer)
    return timer
  }
  guestContext.clearTimeout = (timer) => {
    transferTimers.delete(timer)
    clearTimeout(timer)
  }
  const uploadArgs = { selector: '#file-upload', files: [{ name: 'late.txt', url: 'http://bridge/source' }] }
  const downloadArgs = { sourceUrl: 'https://source.test/file', sinkUrl: 'http://bridge/sink?token=x' }
  const onAbort = (signal) => new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason)
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  try {
    const priorFiles = uploadInput.files
    const priorEvents = uploadInput.events.length
    guestContext.fetch = async () => ({ ok: true, blob: async () => {
      await new Promise(resolve => setTimeout(resolve, 60))
      return { type: 'text/plain' }
    } })
    const lateUpload = await guestTransfer('guestUpload', { ...uploadArgs, deadline: Date.now() + 20 })
    check('late upload cannot attach files or fire events', lateUpload.ok === false && lateUpload.error.includes('[deadline]')
      && uploadInput.files === priorFiles && uploadInput.events.length === priorEvents, lateUpload)

    for (const name of ['guestUpload', 'guestDownloadToSink']) {
      let signal
      guestContext.fetch = async (_url, init) => {
        signal = init.signal
        return { ok: true, headers: { get: () => null },
          blob: () => onAbort(signal), body: { getReader: () => ({ read: () => onAbort(signal) }) } }
      }
      const result = await Promise.race([
        guestTransfer(name, { ...(name === 'guestUpload' ? uploadArgs : downloadArgs), deadline: Date.now() + 30 }),
        new Promise(resolve => setTimeout(() => resolve({ error: 'test watchdog' }), 500)),
      ])
      check(`${name} aborts stalled body reads`, signal?.aborted === true && result.ok === false && result.error.includes('[deadline]'), result)
    }

    for (const name of ['guestUpload', 'guestDownloadToSink']) {
      let signal
      guestContext.fetch = (_url, init) => { signal = init.signal; return onAbort(signal) }
      const result = await Promise.race([
        guestTransfer(name, { ...(name === 'guestUpload' ? uploadArgs : downloadArgs), deadline: Date.now() + 30 }),
        new Promise(resolve => setTimeout(() => resolve({ error: 'test watchdog' }), 500)),
      ])
      check(`${name} aborts stalled fetch`, signal?.aborted === true && result.ok === false && result.error.includes('[deadline]'), result)
    }

    const previousFallbacks = saveRequests.length
    for (const phase of ['chunk', 'done']) {
      guestContext.fetch = async (url, init) => {
        if (String(url).startsWith('https://source.test')) return transferFetch('data:text/plain;base64,aGk=', init)
        if (String(url).includes(phase === 'chunk' ? 'chunk=' : 'done=1')) throw new TypeError('sink network failed')
        return transferFetch(url, init)
      }
      const result = await send({ id: `sink-${phase}`, action: 'download', sessionId: 'session-1', tabId: tab.tabId,
        url: downloadArgs.sourceUrl, sink: { url: downloadArgs.sinkUrl } })
      check(`sink ${phase} network failure never falls back`, result.ok === false && result.error.includes('[transfer-failed]')
        && saveRequests.length === previousFallbacks, result)
    }
    guestContext.fetch = transferFetch
    const success = await guestTransfer('guestUpload', { ...uploadArgs, files: [{name:'ok.txt',url:'http://bridge/source?token=ok'}], deadline: Date.now() + 500 })
    check('short deadline upload succeeds while within budget', success.ok === true && uploadInput.files[0].name === 'ok.txt', success)
    const downloaded = await guestTransfer('guestDownloadToSink', { sourceUrl: 'data:text/plain;base64,aGk=',
      sinkUrl: downloadArgs.sinkUrl, deadline: Date.now() + 500 })
    check('short deadline download succeeds while within budget', downloaded.ok === true && downloaded.bytes === bridgeMock.download.length, downloaded)
    check('all transfer timers are cleaned up', transferTimers.size === 0, transferTimers.size)
  } finally {
    guestContext.fetch = transferFetch
    guestContext.setTimeout = originalTimer
    guestContext.clearTimeout = originalClearTimer
    for (const timer of transferTimers) clearTimeout(timer)
  }

  const waitVisible = await send({ id: 'w1', action: 'waitForSelector', sessionId: 'session-1', tabId: tab.tabId, selector: '#q', state: 'visible' })
  check('waitForSelector visible', waitVisible.ok === true && waitVisible.value.matched === true, JSON.stringify(waitVisible.value).slice(0, 200))
  const waitHidden = await send({ id: 'w2', action: 'waitForSelector', sessionId: 'session-1', tabId: tab.tabId, selector: '#missing', state: 'hidden', timeoutMs: 150 })
  check('waitForSelector hidden resolves', waitHidden.ok === true && waitHidden.value.matched === true, JSON.stringify(waitHidden.value).slice(0, 200))
  const waitLoad = await send({ id: 'w3', action: 'waitForLoadState', sessionId: 'session-1', tabId: tab.tabId, loadState: 'load' })
  check('waitForLoadState matches', waitLoad.ok === true && waitLoad.value.matched === true, JSON.stringify(waitLoad.value).slice(0, 200))
  const waitUrl = await send({ id: 'w4', action: 'waitForURL', sessionId: 'session-1', tabId: tab.tabId, url: 'example.test', match: 'contains' })
  check('waitForURL matches', waitUrl.ok === true && waitUrl.value.matched === true, JSON.stringify(waitUrl.value).slice(0, 200))
  const waitNav = await send({ id: 'w5', action: 'waitForNavigation', sessionId: 'session-1', tabId: tab.tabId, timeoutMs: 150 })
  check('waitForNavigation times out cleanly', waitNav.ok === true && waitNav.value.matched === false, JSON.stringify(waitNav.value).slice(0, 200))

  const batchTurn = await send({ id: 'b1', action: 'batch', sessionId: 'session-1', tabId: tab.tabId, steps: [{ action: 'click', contains: 'Submit answer' }, { action: 'snapshot', maxElements: 50 }] })
  check('batch runs steps in one call', batchTurn.ok === true && batchTurn.value.steps.length === 2 && batchTurn.value.allOk === true && typeof batchTurn.value.steps[1].value.text === 'string', JSON.stringify(batchTurn.value).slice(0, 500))
  const batchFail = await send({ id: 'b2', action: 'batch', sessionId: 'session-1', tabId: tab.tabId, steps: [{ action: 'click', selector: '#nope' }, { action: 'help' }] })
  check('batch stops on error', batchFail.ok === true && batchFail.value.allOk === false && batchFail.value.steps.length === 1, JSON.stringify(batchFail.value).slice(0, 300))

  const clipShot = await send({ id: 'sc1', action: 'screenshot', sessionId: 'session-1', tabId: tab.tabId, clip: { x: 10, y: 20, width: 300, height: 200 } })
  check('screenshot clip forwarded', clipShot.ok === true && webview.captureCalls.at(-1).width === 300 && clipShot.value.clip.width === 300, JSON.stringify(webview.captureCalls.at(-1)))

  // --- browser lifecycle actions ---
  const zoomSet = await send({ id: 'z1', action: 'zoom', sessionId: 'session-1', tabId: tab.tabId, zoomFactor: 1.5 })
  check('zoom sets and reports factor', zoomSet.ok === true && zoomSet.value.zoom === 1.5, JSON.stringify(zoomSet.value))
  const viewportTurn = await send({ id: 'v1', action: 'viewport', sessionId: 'session-1', tabId: tab.tabId })
  check('viewport reports CSS viewport and frame', viewportTurn.ok === true && viewportTurn.value.viewport.width === 1280 && viewportTurn.value.frame.width === 1024, JSON.stringify(viewportTurn.value))
  const shown = await send({ id: 'sh1', action: 'show', sessionId: 'session-1' })
  check('show expands the sidebar', shown.ok === true && shown.value.expanded === true, JSON.stringify(shown.value))
  const hidden = await send({ id: 'sh2', action: 'hide', sessionId: 'session-1' })
  check('hide collapses the sidebar', hidden.ok === true && hidden.value.expanded === false, JSON.stringify(hidden.value))

  const entered = await send({ id: 'fs1', action: 'fullscreen', sessionId: 'session-1', fullscreen: true })
  check('fullscreen enters the fullscreen presentation', entered.ok === true && entered.value.fullscreen === true && entered.value.expanded === true, JSON.stringify(entered.value))
  const left = await send({ id: 'fs2', action: 'fullscreen', sessionId: 'session-1', fullscreen: false })
  check('fullscreen leaves without collapsing', left.ok === true && left.value.fullscreen === false && left.value.expanded === true, JSON.stringify(left.value))
  const toggled = await send({ id: 'fs3', action: 'fullscreen', sessionId: 'session-1' })
  check('fullscreen toggles when no state is given', toggled.ok === true && toggled.value.fullscreen === true, JSON.stringify(toggled.value))
  await send({ id: 'fs4', action: 'fullscreen', sessionId: 'session-1', fullscreen: false })
  await send({ id: 'sh3', action: 'hide', sessionId: 'session-1' })
  const finalized = await send({ id: 'f1', action: 'finalize', sessionId: 'session-1', tabId: tab.tabId, mark: 'deliverable' })
  check('finalize marks a tab', finalized.ok === true && finalized.value.marks[tab.tabId] === 'deliverable', JSON.stringify(finalized.value))
  const markedList = await send({ id: 'l9', action: 'list', sessionId: 'session-1' })
  check('list carries mark, frame and zoom', markedList.ok === true && markedList.value.tabs.some((entry) => entry.mark === 'deliverable' && entry.frame !== undefined && entry.zoom !== undefined), JSON.stringify(markedList.value.tabs))
  const reused = await send({ id: 'o9', action: 'open', sessionId: 'session-1', url: 'https://example.test/other', reuse: true })
  check('open reuses a same-site tab', reused.ok === true && reused.value.reused === true && reused.value.tabId === tab.tabId, JSON.stringify(reused.value))
  const statusCaps = await send({ id: 'st2', action: 'status', sessionId: 'session-1' })
  check('status reports capabilities', statusCaps.ok === true && statusCaps.value.capabilities !== undefined && statusCaps.value.capabilities.snapshot === true, JSON.stringify(statusCaps.value).slice(0, 300))

  // --- back/forward, viewport resize, fullPage, dialog and shadow/iframe snapshot ---
  webview.canBack = true
  webview.canForward = true
  const backTurn = await send({ id: 'nx1', action: 'back', sessionId: 'session-1', tabId: tab.tabId })
  check('back uses native history', backTurn.ok === true && webview.backCalls === 1 && backTurn.value.canGoBack === true, JSON.stringify(backTurn.value))
  const forwardTurn = await send({ id: 'nx2', action: 'forward', sessionId: 'session-1', tabId: tab.tabId })
  check('forward uses native history', forwardTurn.ok === true && webview.forwardCalls === 1, JSON.stringify(forwardTurn.value))

  const baseWidth = webview.style.width ?? ''
  const resized = await send({ id: 'vp1', action: 'viewport', sessionId: 'session-1', tabId: tab.tabId, width: 500, height: 700 })
  check('viewport resizes the native guest element', resized.ok === true && webview.style.width === '500px' && webview.style.height === '700px' && resized.value.applied.width === 500, JSON.stringify({ value: resized.value, style: webview.style }))
  const resetViewport = await send({ id: 'vp2', action: 'viewport', sessionId: 'session-1', tabId: tab.tabId, reset: true })
  check('viewport reset restores layout', resetViewport.ok === true && (webview.style.width ?? '') === baseWidth && resetViewport.value.applied === 'reset', JSON.stringify({ value: resetViewport.value, style: webview.style }))

  const fullShot = await send({ id: 'fp1', action: 'screenshot', sessionId: 'session-1', tabId: tab.tabId, fullPage: true })
  check('fullPage screenshot marks itself', fullShot.ok === true && fullShot.value.fullPage === true && typeof fullShot.value.base64 === 'string', JSON.stringify({ ...fullShot.value, base64: '…' }).slice(0, 240))

  const policy = await send({ id: 'dg1', action: 'dialog', sessionId: 'session-1', tabId: tab.tabId, policy: 'accept' })
  check('dialog policy configures answers', policy.ok === true && policy.value.policy === 'accept', JSON.stringify(policy.value))
  const confirmed = await send({ id: 'dg2', action: 'eval', sessionId: 'session-1', tabId: tab.tabId, code: 'window.confirm("sure?")' })
  const dialogRead = await send({ id: 'dg3', action: 'dialog', sessionId: 'session-1', tabId: tab.tabId })
  check('dialogs are recorded without blocking', confirmed.ok === true && confirmed.value.result === 'true' && dialogRead.value.dialogs.some((entry) => entry.kind === 'confirm' && entry.message === 'sure?'), JSON.stringify({ confirmed: confirmed.value, dialogs: dialogRead.value.dialogs }))

  const shadowButton = new FakeElement('button', { attrs: { 'aria-label': 'Inside shadow' }, rect: { x: 10, y: 840, width: 90, height: 24 }, text: 'shadow' })
  const shadowInput = new FakeInputElement('input', { attrs: { id: 'shadow-q', type: 'text', 'aria-label': 'Shadow field' }, rect: { x: 10, y: 800, width: 180, height: 24 } })
  const shadowHost = new FakeElement('div', { attrs: { id: 'shadow-host' }, rect: { x: 10, y: 800, width: 200, height: 100 }, text: '' })
  shadowHost.shadowRoot = { children: [shadowButton, shadowInput] }
  shadowButton.getRootNode = () => ({ host: shadowHost })
  shadowInput.getRootNode = () => ({ host: shadowHost })
  const frameButton = new FakeElement('button', { attrs: { 'aria-label': 'Inside frame' }, rect: { x: 10, y: 880, width: 90, height: 24 }, text: 'frame' })
  const frame = new FakeElement('iframe', { attrs: { id: 'inner-frame', src: '/inner.html' }, rect: { x: 10, y: 880, width: 300, height: 120 }, text: '' })
  frame.contentDocument = { body: { children: [frameButton] } }
  body.append(shadowHost)
  body.append(frame)
  const deepSnap = await send({ id: 'ds1', action: 'snapshot', sessionId: 'session-1', tabId: tab.tabId, maxElements: 100 })
  check('snapshot walks shadow roots and same-origin iframes',
    deepSnap.ok === true && deepSnap.value.text.includes('[shadow]') && deepSnap.value.text.includes('[frame]')
    && deepSnap.value.text.includes('Inside shadow') && deepSnap.value.text.includes('Inside frame'),
    deepSnap.value.text.slice(0, 1200))
  const shadowInputRef = /- \[(e\d+)\] textbox "Shadow field"[^\n]*\[shadow\]/.exec(deepSnap.value.text)?.[1]
  const shadowRead = shadowInputRef === undefined
    ? { ok: false, error: 'no shadow ref' }
    : await send({ id: 'ds2', action: 'read', sessionId: 'session-1', tabId: tab.tabId, ref: shadowInputRef, mode: 'state' })
  check('shadow refs work for element reads', shadowRead.ok === true && shadowRead.value.target?.ref === shadowInputRef, JSON.stringify(shadowRead).slice(0, 300))
  const shadowType = shadowInputRef === undefined
    ? { ok: false, error: 'no shadow ref' }
    : await send({ id: 'ds3', action: 'type', sessionId: 'session-1', tabId: tab.tabId, ref: shadowInputRef, text: 'typed', clear: true })
  check('shadow refs work for fill typing', shadowType.ok === true && shadowInput.value === 'typed', JSON.stringify({ shadowType, value: shadowInput.value }).slice(0, 300))
  const oldSnapshotRef = /- \[(e\d+)\]/.exec(deepSnap.value.text)?.[1]
  const frontButton = new FakeElement('button', { attrs: { id: 'front-extra' }, rect: { x: 20, y: 20, width: 80, height: 24 }, text: 'front extra' })
  body.children.unshift(frontButton)
  await send({ id: 'ds2a', action: 'snapshot', sessionId: 'session-1', tabId: tab.tabId, maxElements: 100 })
  const retargetRead = await send({ id: 'ds2b', action: 'read', sessionId: 'session-1', tabId: tab.tabId, ref: oldSnapshotRef, mode: 'text' })
  check('old refs do not retarget after a new snapshot',
    retargetRead.ok === false && String(retargetRead.error).includes('stale-ref'),
    JSON.stringify(retargetRead).slice(0, 300))
  body.children.shift()

  // --- timeout helpers and hung-page resilience ---
  const timeoutError = await moduleExports.__test.withTimeout(new Promise(() => {}), 80, 'Probe')
    .then(() => null, (error) => error.message)
  check('withTimeout rejects hung operations', typeof timeoutError === 'string' && timeoutError.includes('did not finish within'), timeoutError)

  const originalExecute = webview.executeJavaScript
  const originalGuestTimeout = moduleExports.__test.TIMEOUTS.guest
  const originalLoadURL = webview.loadURL
  const originalNavigationTimeout = moduleExports.__test.TIMEOUTS.navigation
  try {
    moduleExports.__test.TIMEOUTS.guest = 150
    webview.executeJavaScript = () => new Promise(() => {})
    const hungRead = await send({ id: 'h1', action: 'read', sessionId: 'session-1', tabId: tab.tabId })
    check('hung page becomes a command error', hungRead.ok === false && String(hungRead.error).includes('did not finish within'), hungRead.error)
    webview.executeJavaScript = originalExecute
    moduleExports.__test.TIMEOUTS.guest = originalGuestTimeout
    const recoveredList = await send({ id: 'h2', action: 'list', sessionId: 'session-1' })
    check('bridge keeps polling after a hung command', recoveredList.ok === true && Array.isArray(recoveredList.value.tabs), JSON.stringify(recoveredList).slice(0, 160))

    moduleExports.__test.TIMEOUTS.navigation = 150
    webview.loadURL = () => new Promise(() => {})
    const hungNavigation = await send({ id: 'h3', action: 'navigate', sessionId: 'session-1', tabId: tab.tabId, url: 'https://example.test/hang' })
    check('hung navigation becomes a command error', hungNavigation.ok === false && String(hungNavigation.error).includes('did not finish within'), hungNavigation.error)
    webview.loadURL = originalLoadURL
    moduleExports.__test.TIMEOUTS.navigation = originalNavigationTimeout
    const recoveredAfterNavigation = await send({ id: 'h4', action: 'list', sessionId: 'session-1' })
    check('bridge keeps polling after a hung navigation', recoveredAfterNavigation.ok === true, JSON.stringify(recoveredAfterNavigation).slice(0, 160))
  } finally {
    webview.executeJavaScript = originalExecute
    webview.loadURL = originalLoadURL
    moduleExports.__test.TIMEOUTS.guest = originalGuestTimeout
    moduleExports.__test.TIMEOUTS.navigation = originalNavigationTimeout
  }

  // --- off-screen support ---
  sidebar.setMounted('session-2')
  const backgroundRead = await send({ id: 'b1', action: 'read', sessionId: 'session-1', tabId: tab.tabId })
  check('background read works with note', backgroundRead.ok === true && typeof backgroundRead.value.note === 'string'
    && backgroundRead.value.note.includes('not visible right now'), backgroundRead.value?.note)
  const backgroundOpen = await send({ id: 'b2', action: 'open', sessionId: 'session-1', url: 'https://example.test/x' })
  check('background open refuses', backgroundOpen.ok === false && backgroundOpen.error.includes('showing conversation session-2'), backgroundOpen.error)
  const backgroundShot = await send({ id: 'b3', action: 'screenshot', sessionId: 'session-1', tabId: tab.tabId })
  check('background screenshots refuse', backgroundShot.ok === false && backgroundShot.error.includes('[offscreen]'), backgroundShot.error)
  sidebar.setMounted('session-1')

  // --- session mismatch on page actions is refused ---
  const mismatchRead = await send({ id: 'm1', action: 'read', sessionId: 'session-9', tabId: tab.tabId })
  check('unknown session surface refuses', mismatchRead.ok === false
    && mismatchRead.error.includes('no right-sidebar surface'), mismatchRead.error)

  // --- navigation evidence survives a document replacement ---
  const commitDocument = (url, title) => {
    webview.url = url
    webview.title = title
    guestFrameEvents.dispatchEvent(Object.assign(new Event('did-navigate'), { url, isMainFrame: true }))
    guestFrameEvents.dispatchEvent(new Event('dom-ready'))
    guestFrameEvents.dispatchEvent(new Event('did-finish-load'))
  }
  const originalSendInputEvent = webview.sendInputEvent
  try {
    // A click that replaces the document destroys the DOM observer the baseline lived in.
    webview.sendInputEvent = (event) => {
      originalSendInputEvent.call(webview, event)
      if (event.type !== 'mouseUp') return
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-start-navigation'), { url: 'https://next.test/help', isMainFrame: true }))
      commitDocument('https://next.test/help', 'Help')
    }
    const replacedClick = await send({ id: 'nv1', action: 'click', sessionId: 'session-1', tabId: tab.tabId, contains: 'Submit answer' })
    check('a click that replaces the document reports the destination',
      replacedClick.ok === true && replacedClick.value.observed?.navigated === true
        && replacedClick.value.observed.url === 'https://next.test/help' && replacedClick.value.observed.title === 'Help',
      JSON.stringify(replacedClick.value?.observed))

    // A slow destination: nothing has committed yet when the reply is due.
    webview.sendInputEvent = (event) => {
      originalSendInputEvent.call(webview, event)
      if (event.type !== 'mouseUp') return
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-start-navigation'), { url: 'https://next.test/slow', isMainFrame: true }))
    }
    const slowStartedAt = Date.now()
    const slowClick = await send({ id: 'nv2', action: 'click', sessionId: 'session-1', tabId: tab.tabId, contains: 'Submit answer' })
    const slowMs = Date.now() - slowStartedAt
    check('a slow navigation reports its pending destination instead of waiting for the load',
      slowClick.ok === true && slowClick.value.observed?.navigating === true
        && slowClick.value.observed.pendingUrl === 'https://next.test/slow' && slowMs < 2500,
      JSON.stringify({ observed: slowClick.value?.observed, ms: slowMs }))

    webview.sendInputEvent = (event) => {
      originalSendInputEvent.call(webview, event)
      if (event.type !== 'mouseUp') return
      const url = 'https://next.test/still-parsing'
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-start-navigation'), { url, isMainFrame: true }))
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-navigate'), { url }))
    }
    const parsingClick = await send({ id: 'nv-committed', action: 'click', sessionId: 'session-1', tabId: tab.tabId, contains: 'Submit answer' })
    check('a committed destination is still loading until DOM ready',
      parsingClick.ok === true && parsingClick.value.observed?.navigating === true
        && parsingClick.value.observed.pendingUrl === 'https://next.test/still-parsing',
      parsingClick.value?.observed)

    webview.sendInputEvent = (event) => {
      originalSendInputEvent.call(webview, event)
      if (event.type !== 'mouseUp') return
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-navigate-in-page'), {
        url: 'https://example.test/page#step', isMainFrame: true,
      }))
      const url = 'https://next.test/after-step'
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-start-navigation'), { url, isMainFrame: true }))
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-navigate'), { url }))
    }
    const nextClick = await send({ id: 'nv-after-step', action: 'click', sessionId: 'session-1', tabId: tab.tabId, contains: 'Submit answer' })
    check('an in-page change cannot mark the following new document ready',
      nextClick.ok === true && nextClick.value.observed?.navigating === true
        && nextClick.value.observed.pendingUrl === 'https://next.test/after-step',
      nextClick.value?.observed)

    webview.sendInputEvent = (event) => {
      originalSendInputEvent.call(webview, event)
      if (event.type !== 'mouseUp') return
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-fail-load'), {
        isMainFrame: true,
        errorDescription: 'ERR_CONNECTION_REFUSED',
      }))
    }
    const failedClick = await send({ id: 'nv3', action: 'click', sessionId: 'session-1', tabId: tab.tabId, contains: 'Submit answer' })
    check('a failed main-frame navigation is reported as a failure',
      failedClick.ok === true && failedClick.value.observed?.navigationError === 'ERR_CONNECTION_REFUSED',
      JSON.stringify(failedClick.value?.observed))
  } finally {
    webview.sendInputEvent = originalSendInputEvent
  }

  // --- back/forward report the destination document, not the page still on screen ---
  const originalGoBack = webview.goBack
  const originalGoForward = webview.goForward
  try {
    webview.canBack = true
    webview.canForward = true
    webview.goBack = function () {
      this.backCalls += 1
      setTimeout(() => commitDocument('https://example.test/home', 'Home'), 20)
    }
    const backTurn = await send({ id: 'nx1', action: 'back', sessionId: 'session-1', tabId: tab.tabId })
    check('back reports the destination document',
      backTurn.ok === true && backTurn.value.url === 'https://example.test/home' && backTurn.value.title === 'Home',
      JSON.stringify(backTurn.value))
    webview.goForward = function () {
      this.forwardCalls += 1
      setTimeout(() => commitDocument('https://next.test/help', 'Help'), 20)
    }
    const forwardTurn = await send({ id: 'nx2', action: 'forward', sessionId: 'session-1', tabId: tab.tabId, waitUntil: 'load' })
    check('forward reports the destination document once it has loaded',
      forwardTurn.ok === true && forwardTurn.value.url === 'https://next.test/help' && forwardTurn.value.title === 'Help',
      JSON.stringify(forwardTurn.value))

    let finishTimer
    webview.goForward = function () {
      this.forwardCalls += 1
      this.url = 'https://next.test/loading'
      this.title = 'Loading'
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-start-navigation'), { url: this.url, isMainFrame: true, isInPlace: false }))
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-navigate'), { url: this.url }))
      this.url += '#section'
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-start-navigation'), { url: this.url, isMainFrame: true, isInPlace: true }))
      guestFrameEvents.dispatchEvent(Object.assign(new Event('did-navigate-in-page'), { url: this.url, isMainFrame: true }))
      finishTimer = setTimeout(() => {
        this.title = 'Loaded destination'
        guestFrameEvents.dispatchEvent(new Event('did-finish-load'))
      }, 150)
    }
    try {
      const loadingForward = await send({ id: 'nx-loading', action: 'forward', sessionId: 'session-1', tabId: tab.tabId, waitUntil: 'load', timeoutMs: 1000 })
      check('forward waits for load after an in-page URL change on the new document',
        loadingForward.ok === true && loadingForward.value.title === 'Loaded destination'
          && loadingForward.value.url === 'https://next.test/loading#section',
        loadingForward.value ?? loadingForward.error)
    } finally {
      clearTimeout(finishTimer)
    }

    webview.goBack = function () { this.backCalls += 1 }
    const stalledBack = await send({ id: 'nx3', action: 'back', sessionId: 'session-1', tabId: tab.tabId, timeoutMs: 150 })
    check('a traversal that never commits is a timeout, not a stale success',
      stalledBack.ok === false && String(stalledBack.error).includes('navigation-timeout'), stalledBack.error)
  } finally {
    webview.goBack = originalGoBack
    webview.goForward = originalGoForward
    webview.canBack = false
    webview.canForward = false
  }

  // --- ui5 web components: open shadow roots, slots and same-origin iframes ---
  const savedBodyChildren = body.children.slice()
  try {
    const makeSlot = (assigned = [], fallback = []) => {
      const slot = new FakeElement('slot', { style: { display: 'contents' } })
      for (const child of fallback) slot.append(child)
      // Like the real DOM: assignedElements() yields elements only, assignedNodes() every node.
      slot.assignedElements = () => assigned.filter((node) => node && typeof node.tagName === 'string')
      slot.assignedNodes = () => assigned
      return slot
    }
    // A ui5-bar sits inside a same-origin iframe that is itself burrowed eight levels deep.
    let wrap = new FakeElement('div', { attrs: { id: 'sap-deep-wrap' }, rect: { x: 0, y: 0, width: 800, height: 400 } })
    const wrapRoot = wrap
    for (let level = 0; level < 9; level += 1) {
      const inner = new FakeElement('div', { rect: { x: 0, y: 0, width: 800, height: 400 } })
      wrap.append(inner)
      wrap = inner
    }
    const deepFrame = new FakeElement('iframe', { attrs: { id: 'sap-deep-frame', src: '/sap-inner.html' }, rect: { x: 20, y: 40, width: 600, height: 300 } })
    wrap.append(deepFrame)
    const nextHost = new FakeElement('ui5-button', { attrs: { slot: 'endContent' }, rect: { x: 400, y: 10, width: 80, height: 32 } })
    const nextButton = new FakeElement('button', { attrs: { type: 'button' }, rect: { x: 400, y: 10, width: 80, height: 32 } })
    nextButton.append(makeSlot([{ nodeType: 3, nodeValue: 'Next', textContent: 'Next' }]))
    const cancelHost = new FakeElement('ui5-button', { attrs: { slot: 'endContent' }, rect: { x: 490, y: 10, width: 80, height: 32 } })
    const cancelButton = new FakeElement('button', { attrs: { type: 'button' }, rect: { x: 490, y: 10, width: 80, height: 32 } })
    cancelButton.append(makeSlot([], [new FakeElement('span', { rect: { x: 490, y: 10, width: 60, height: 20 }, text: 'Cancel' })]))
    const ui5Bar = new FakeElement('ui5-bar', { rect: { x: 0, y: 0, width: 600, height: 48 } })
    ui5Bar.append(nextHost)
    ui5Bar.append(cancelHost)
    const barSlot = makeSlot([nextHost, cancelHost])
    const barContainer = new FakeElement('div', { rect: { x: 0, y: 0, width: 600, height: 48 } })
    barContainer.append(barSlot)
    const frameDocument = attachFrameDocument(deepFrame, [ui5Bar])
    attachShadow(ui5Bar, [barContainer], frameDocument)
    attachShadow(nextHost, [nextButton], frameDocument)
    attachShadow(cancelHost, [cancelButton], frameDocument)

    // The Save menu renders into a 0x0 static area with two nested shadow roots.
    const staticArea = new FakeElement('ui5-static-area-item', { rect: { x: 0, y: 0, width: 0, height: 0 }, style: { display: 'contents' } })
    const ui5Menu = new FakeElement('ui5-menu', { rect: { x: 50, y: 60, width: 200, height: 80 } })
    const saveAsItem = new FakeElement('li', { attrs: { id: 'ui5wc_108-menu-item-1', role: 'menuitem' }, rect: { x: 54, y: 64, width: 190, height: 32 }, text: 'Save As' })
    attachShadow(ui5Menu, [saveAsItem])
    attachShadow(staticArea, [ui5Menu])

    // Containers that do not paint a box keep their children; display:none does not.
    const zeroWrap = new FakeElement('div', { rect: { x: 0, y: 0, width: 0, height: 0 } })
    zeroWrap.append(new FakeElement('button', { attrs: { id: 'zero-wrap-btn' }, rect: { x: 20, y: 120, width: 90, height: 28 }, text: 'Zero Wrap Btn' }))
    const contentsWrap = new FakeElement('div', { rect: { x: 0, y: 0, width: 0, height: 0 }, style: { display: 'contents' } })
    contentsWrap.append(new FakeElement('button', { attrs: { id: 'contents-wrap-btn' }, rect: { x: 20, y: 160, width: 90, height: 28 }, text: 'Contents Btn' }))
    const hiddenWrap = new FakeElement('div', { rect: { x: 20, y: 240, width: 120, height: 40 }, style: { display: 'none' } })
    hiddenWrap.append(new FakeElement('button', { attrs: { id: 'display-none-btn' }, rect: { x: 20, y: 240, width: 90, height: 28 }, text: 'Display None Btn' }))
    body.append(zeroWrap)
    body.append(contentsWrap)
    body.append(hiddenWrap)

    // A tabcontainer renders its tabs in the shadow root; the light-DOM ui5-tab is 0x0.
    const tabContainer = new FakeElement('ui5-tabcontainer', { rect: { x: 20, y: 280, width: 400, height: 120 } })
    tabContainer.append(new FakeElement('ui5-tab', { attrs: { id: 'outline', tabindex: '0' }, rect: { x: 0, y: 0, width: 0, height: 0 }, text: 'Unassigned Tab' }))
    const outlineTab = new FakeElement('div', { attrs: { role: 'tab' }, rect: { x: 24, y: 284, width: 80, height: 32 }, text: 'Outline' })
    attachShadow(tabContainer, [outlineTab, makeSlot([])])
    body.append(tabContainer)

    // A four-word name resolves from the host when the inner slot is empty.
    const labelledHost = new FakeElement('ui5-button', { attrs: { id: 'host-fb', 'aria-label': 'Host Fallback Label' }, rect: { x: 20, y: 360, width: 90, height: 28 } })
    const labelledInner = new FakeElement('button', { attrs: { type: 'button' }, rect: { x: 20, y: 360, width: 90, height: 28 } })
    labelledInner.append(makeSlot([]))
    attachShadow(labelledHost, [labelledInner])
    body.append(labelledHost)

    // A top-level match must win over a deep one with the same selector.
    body.append(new FakeElement('button', { attrs: { id: 'top-dup', 'data-shared': 'dup' }, rect: { x: 20, y: 420, width: 100, height: 28 }, text: 'Top Shared' }))
    const deepDupHost = new FakeElement('div', { attrs: { id: 'deep-dup-host' }, rect: { x: 20, y: 460, width: 100, height: 28 } })
    attachShadow(deepDupHost, [new FakeElement('button', { attrs: { id: 'deep-dup', 'data-shared': 'dup' }, rect: { x: 20, y: 460, width: 100, height: 28 }, text: 'Shadow Shared' })])
    body.append(deepDupHost)

    // An actionable host and its coinciding inner control are one target, not two.
    const dedupHost = new FakeElement('ui5-button', { attrs: { id: 'dedup-host', tabindex: '0', 'aria-label': 'Dedup Save' }, rect: { x: 140, y: 420, width: 110, height: 32 }, text: 'Dedup Save' })
    const dedupInner = new FakeElement('button', { attrs: { id: 'dedup-inner', type: 'button' }, rect: { x: 141, y: 421, width: 108, height: 30 }, text: 'Dedup Save' })
    const decorativeIcon = new FakeElement('ui5-icon', { attrs: { 'aria-hidden': 'true', tabindex: '-1' }, rect: { x: 144, y: 424, width: 16, height: 16 } })
    dedupInner.append(decorativeIcon)
    attachShadow(dedupHost, [dedupInner])
    body.append(dedupHost)

    const searchRect = { x: 280, y: 420, width: 110, height: 32 }
    const searchLabel = { 'aria-label': 'Catalog Search' }
    const searchHost = new FakeElement('ui5-search', { attrs: { ...searchLabel, role: 'searchbox' }, rect: searchRect })
    const searchInput = new FakeInputElement('input', { attrs: searchLabel, rect: searchRect })
    attachShadow(searchHost, [searchInput])
    body.append(searchHost)

    body.append(wrapRoot)
    body.append(staticArea)

    // Deep selectors, text and scope all reach the same elements.
    const deepRead = await send({ id: 'sd1', action: 'read', sessionId: 'session-1', tabId: tab.tabId, selector: '#ui5wc_108-menu-item-1', mode: 'text' })
    check('a selector inside two shadow roots resolves for element reads',
      deepRead.ok === true && deepRead.value.text === 'Save As', JSON.stringify(deepRead).slice(0, 300))
    const deepClick = await send({ id: 'sd2', action: 'click', sessionId: 'session-1', tabId: tab.tabId, selector: '#ui5wc_108-menu-item-1' })
    check('a selector inside two shadow roots resolves for clicks',
      deepClick.ok === true && deepClick.value.target.x === 149 && deepClick.value.target.y === 80, JSON.stringify(deepClick).slice(0, 300))
    const deepContains = await send({ id: 'sd3', action: 'click', sessionId: 'session-1', tabId: tab.tabId, contains: 'Save As' })
    check('visible text finds a shadow menu item', deepContains.ok === true && deepContains.value.target.tag === 'li', JSON.stringify(deepContains).slice(0, 300))
    const topWins = await send({ id: 'sd4', action: 'click', sessionId: 'session-1', tabId: tab.tabId, selector: '[data-shared="dup"]' })
    check('a top-level selector match does not fall through to a shadow match',
      topWins.ok === true && topWins.value.target.label === 'Top Shared', JSON.stringify(topWins).slice(0, 300))

    const pageSnapshot = await send({ id: 'sd5', action: 'snapshot', sessionId: 'session-1', tabId: tab.tabId, maxElements: 200, maxNodes: 600 })
    const pageText = String(pageSnapshot.value?.text ?? '')
    check('a button inside a slotted ui5-bar in a deep same-origin iframe gets a ref',
      pageSnapshot.ok === true && /"Next"\s*\[frame\]\s*\[shadow\]/.test(pageText) && /"Cancel"\s*\[frame\]\s*\[shadow\]/.test(pageText),
      pageText)
    check('box-less containers keep their children while display:none prunes them',
      pageText.includes('"Zero Wrap Btn"') && pageText.includes('"Contents Btn"') && !pageText.includes('"Display None Btn"'),
      pageText)
    check('the rendered tab is listed while the unslotted 0x0 tab is not',
      pageText.includes('tab "Outline" [shadow]') && !pageText.includes('Unassigned Tab'), pageText)
    check('an empty inner slot falls back to the shadow host name',
      pageText.includes('button "Host Fallback Label" [shadow]'), pageText)
    const dedupMatches = pageText.match(/"Dedup Save"/g) ?? []
    check('a host and its coinciding inner control are one ref, and decorative icons are skipped',
      dedupMatches.length === 1 && !pageText.includes('ui5-icon'), pageText)

    const searchFill = await send({ id: 'sd-search', action: 'type', sessionId: 'session-1', tabId: tab.tabId, contains: 'Catalog Search', text: 'blue' })
    check('contains keeps the actual shadow input for a deduplicated host',
      searchFill.ok === true && searchInput.value === 'blue', { target: searchFill.value?.target, error: searchFill.error })

    const scopedMenu = await send({ id: 'sd6', action: 'snapshot', sessionId: 'session-1', tabId: tab.tabId, scope: 'ui5-static-area-item' })
    check('a scope on a shadow host lists the controls inside its shadow root',
      scopedMenu.ok === true && scopedMenu.value.refs >= 1 && String(scopedMenu.value.text).includes('menuitem "Save As"'),
      JSON.stringify(scopedMenu).slice(0, 300))
    const scopedFrame = await send({ id: 'sd7', action: 'snapshot', sessionId: 'session-1', tabId: tab.tabId, scope: '#sap-deep-frame' })
    check('a scope on a same-origin iframe lists the controls inside it',
      scopedFrame.ok === true && String(scopedFrame.value.text).includes('"Next"'), JSON.stringify(scopedFrame).slice(0, 300))

    body.append(new FakeElement('button', { attrs: { id: 'top-next' }, text: 'Next' }))
    const topContains = await send({ id: 'sd-top-contains', action: 'click', sessionId: 'session-1', tabId: tab.tabId, contains: 'Next' })
    check('contains prefers a top-level match even after an iframe-scoped snapshot',
      topContains.ok === true && topContains.value.target.selector === '#top-next',
      topContains.value?.target ?? topContains.error)

    const truncated = await send({ id: 'sd8', action: 'snapshot', sessionId: 'session-1', tabId: tab.tabId, maxNodes: 3 })
    check('a truncated snapshot points at scope and maxNodes',
      truncated.ok === true && truncated.value.truncated === true
        && String(truncated.value.text).includes('scope') && String(truncated.value.text).includes('maxNodes'),
      truncated.value?.text)
  } finally {
    body.children = savedBodyChildren
    guestContext.__dshSidebarSnapshot = undefined
    guestContext.__dshSidebarRefSeq = undefined
  }

  // --- delegated subagent access (delegationAccess on the host half) ---
  // The host half resolves a caller's creation chain and sends it as
  // `sessionChain`: the caller first, then its creator, up to the tree root.
  // `session-1` is the root conversation and owns the only surface; the child
  // session has no surface of its own, like any background subagent.
  const child = 'session-child'
  const chain = [child, 'session-1']
  const rootTab = sidebar.seedBrowserTab('session-1')
  sidebar.setMounted('session-1')
  try {
    const isolated = await send({ id: 'dg0', action: 'list', sessionId: child })
    check('without a chain a conversation still sees only its own tabs',
      isolated.ok === true && isolated.value.tabs.length === 0,
      isolated.value?.tabs?.length)

    const inherited = await send({ id: 'dg1', action: 'list', sessionId: child, sessionChain: chain })
    check('a delegated caller lists the tabs its ancestor owns',
      inherited.ok === true && inherited.value.tabs.some((entry) => entry.tabId === rootTab.tabId),
      inherited.value?.tabs?.map((entry) => entry.tabId))
    check('a delegated list still reports the caller as its session',
      inherited.value.sessionId === child && inherited.value.mounted === false,
      inherited.value?.sessionId)

    const read = await send({ id: 'dg2', action: 'read', sessionId: child, sessionChain: chain, tabId: rootTab.tabId, mode: 'text' })
    check('a delegated caller reads a page through an inherited tab', read.ok === true, read.error)

    const evaluated = await send({ id: 'dg3', action: 'eval', sessionId: child, sessionChain: chain, code: 'document.title' })
    check('a delegated caller without a tab of its own uses an inherited one',
      evaluated.ok === true && evaluated.value.tabId === rootTab.tabId,
      evaluated.value ?? evaluated.error)

    const opened = await send({ id: 'dg4', action: 'open', sessionId: child, sessionChain: chain, url: 'https://example.test/delegated' })
    check('a delegated open creates the tab in the nearest ancestor on screen',
      opened.ok === true && opened.value.reused === false,
      opened.value ?? opened.error)
    const ownedList = await send({ id: 'dg5', action: 'list', sessionId: 'session-1' })
    check('the ancestor conversation can see the tab its subagent opened',
      ownedList.ok === true && ownedList.value.tabs.some((entry) => entry.tabId === opened.value.tabId),
      ownedList.value?.tabs?.map((entry) => entry.tabId))
    const batched = await send({ id: 'dg6', action: 'batch', sessionId: child, sessionChain: chain, tabId: opened.value.tabId, steps: [{ action: 'eval', code: 'document.title' }] })
    check('batch steps keep the chain of a delegated caller',
      batched.ok === true && batched.value.allOk === true,
      batched.value ?? batched.error)
    const closed = await send({ id: 'dg7', action: 'close', sessionId: child, sessionChain: chain, tabId: opened.value.tabId })
    check('a delegated caller closes the tab it opened', closed.ok === true && closed.value.tabId === opened.value.tabId,
      closed.value ?? closed.error)

    const foreign = await send({ id: 'dg8', action: 'read', sessionId: child, sessionChain: chain, tabId: 'tab-not-on-chain', mode: 'text' })
    check('a tab outside the chain is not reachable through inheritance', foreign.ok === false, foreign.value)

    // The sidebar's public tab commands act on the conversation on screen, so
    // a delegated open needs an ancestor there — and never its own conversation.
    sidebar.setMounted('session-2')
    const abroad = await send({ id: 'dg9', action: 'open', sessionId: child, sessionChain: chain, url: 'https://example.test/abroad' })
    check('a delegated open refuses while another conversation is on screen and creates nothing',
      abroad.ok === false && /ancestor conversation/.test(abroad.error ?? '') && /session-2/.test(abroad.error ?? '')
      && !sidebar.openTabs.getSnapshot().some((tab) => tab.url === 'https://example.test/abroad'),
      abroad.error ?? abroad.value)

    const childRoot = { dataset: { sidebarRightSession: child }, querySelectorAll: () => [] }
    surfaceRoots.push(childRoot)
    sidebar.setMounted(child)
    let selfShown
    try {
      selfShown = await send({ id: 'dg10', action: 'open', sessionId: child, sessionChain: chain, url: 'https://example.test/self' })
    } finally {
      surfaceRoots.pop()
      sidebar.setMounted('session-1')
    }
    check('a delegated open never plants a tab in the subagent\'s own conversation',
      selfShown.ok === false && /its own conversation/.test(selfShown.error ?? '')
      && !sidebar.openTabs.getSnapshot().some((tab) => tab.sessionId === child),
      selfShown.error ?? selfShown.value)

    // Close and focus go through the tab's owner, which must be on screen.
    const inheritedTab = sidebar.seedBrowserTab('session-1')
    const closedInherited = await send({ id: 'dg11', action: 'close', sessionId: child, sessionChain: chain, tabId: inheritedTab.tabId })
    check('a delegated caller closes an inherited tab while its owner is on screen',
      closedInherited.ok === true && closedInherited.value.tabId === inheritedTab.tabId,
      closedInherited.error)
    const hiddenTab = sidebar.seedBrowserTab('session-1')
    sidebar.setMounted('session-2')
    const refusedClose = await send({ id: 'dg12', action: 'close', sessionId: child, sessionChain: chain, tabId: hiddenTab.tabId })
    check('a delegated close is refused while the owner is hidden and leaves the tab open',
      refusedClose.ok === false && /conversation that owns the tab/.test(refusedClose.error ?? '')
      && sidebar.openTabs.getSnapshot().some((tab) => tab.tabId === hiddenTab.tabId),
      refusedClose.error ?? refusedClose.value)

    // The offscreen note follows the tab's owner, not the caller.
    const hiddenRead = await send({ id: 'dg13', action: 'read', sessionId: child, sessionChain: chain, tabId: rootTab.tabId, mode: 'text' })
    check('an inherited tab read carries the offscreen note while its owner is hidden',
      hiddenRead.ok === true && typeof hiddenRead.value.note === 'string', hiddenRead.value?.note ?? hiddenRead.error)
    sidebar.setMounted('session-1')
    const visibleRead = await send({ id: 'dg14', action: 'read', sessionId: child, sessionChain: chain, tabId: rootTab.tabId, mode: 'text' })
    check('an inherited tab read carries no offscreen note while its owner is on screen',
      visibleRead.ok === true && visibleRead.value.note === undefined, visibleRead.value?.note)
    sidebar.close(hiddenTab.tabId)
  } finally {
    surfaceRoots.length = 0
    surfaceRoots.push(sessionRoot)
    sidebar.setMounted('session-1')
    sidebar.close(rootTab.tabId)
  }

  // --- teardown stops polling ---
  stopBridge()
  const pollCount = polls.length
  await new Promise((resolve) => setTimeout(resolve, 120))
  check('bridge stops after dispose', polls.length === pollCount, `${polls.length} vs ${pollCount}`)

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
  process.exitCode = failures === 0 ? 0 : 1
}

main().catch((error) => {
  console.error('harness crashed:', error)
  process.exitCode = 1
})
