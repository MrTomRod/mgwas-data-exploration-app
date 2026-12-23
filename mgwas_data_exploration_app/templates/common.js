"use strict"

/** Helpers shared by overview.html and trait.html. No external dependencies. */
const App = (() => {

    // -------------------------------------------------------------------- DOM

    /**
     * Create a DOM element.
     *
     * @param {string} tag e.g. 'div' or 'div.class1.class2'. Prefix 'svg:' creates SVG elements.
     * @param {Object} props Attributes. Special: on* (event listeners), html (trusted markup only!)
     * @param {...(Node|string|null)} children Strings are inserted as text, never as markup.
     */
    const el = (tag, props = {}, ...children) => {
        const isSvg = tag.startsWith('svg:')
        const [name, ...classes] = tag.replace('svg:', '').split('.')
        const element = isSvg ? document.createElementNS('http://www.w3.org/2000/svg', name) : document.createElement(name)
        if (classes.length) element.setAttribute('class', classes.join(' '))
        for (const [key, value] of Object.entries(props)) {
            if (value === null || value === undefined || value === false) continue
            if (key.startsWith('on')) element.addEventListener(key.slice(2), value)
            else if (key === 'html') element.innerHTML = value
            else element.setAttribute(key, value === true ? '' : value)
        }
        element.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false))
        return element
    }

    const byId = (id) => document.getElementById(id)

    const ALLOWED_TAGS = new Set(['A', 'B', 'BR', 'CODE', 'EM', 'I', 'SPAN', 'STRONG', 'SUB', 'SUP'])

    /** Convert metadata to DOM nodes: links are clickable, simple formatting is kept, everything else is text. */
    const richText = (value) => {
        value = String(value)
        const fragment = document.createDocumentFragment()
        if (/<\/?[a-z][^>]*>/i.test(value)) {
            const copy = (source, target) => {
                for (const node of source.childNodes) {
                    if (node.nodeType === Node.TEXT_NODE) {
                        target.append(node.textContent)
                    } else if (node.nodeType === Node.ELEMENT_NODE) {
                        let next = target
                        if (ALLOWED_TAGS.has(node.tagName)) {
                            next = document.createElement(node.tagName)
                            const href = node.getAttribute('href')
                            if (node.tagName === 'A' && /^(https?:|mailto:|[./#])/i.test(href ?? '')) next.href = href
                            target.append(next)
                        }
                        copy(node, next)
                    }
                }
            }
            copy(new DOMParser().parseFromString(value, 'text/html').body, fragment)
        } else {
            value.split(/(https?:\/\/[^\s,;"'<>]+)/).forEach((part, i) =>
                fragment.append(i % 2 ? el('a', {href: part}, part) : part))
        }
        return fragment
    }


    // ------------------------------------------------------------------- data

    const fetchOk = async (url) => {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`)
        return response
    }
    const loadJSON = (url) => fetchOk(url).then(r => r.json())
    const loadText = (url) => fetchOk(url).then(r => r.text())

    /** Parse tab-separated values, including quoted fields. Returns {fields: [str], data: [{field: str}]} */
    const parseTSV = (text) => {
        const rows = []
        let row = []
        let i = text.charCodeAt(0) === 0xFEFF ? 1 : 0
        while (i < text.length) {
            let value
            if (text[i] === '"') {
                value = ''
                i++
                while (i < text.length) {
                    const end = text.indexOf('"', i)
                    if (end === -1) {
                        value += text.slice(i)
                        i = text.length
                    } else if (text[end + 1] === '"') {
                        value += text.slice(i, end + 1)
                        i = end + 2
                    } else {
                        value += text.slice(i, end)
                        i = end + 1
                        break
                    }
                }
            } else {
                let end = i
                while (end < text.length && text[end] !== '\t' && text[end] !== '\n') end++
                value = text.slice(i, end)
                if (value.endsWith('\r')) value = value.slice(0, -1)
                i = end
            }
            row.push(value)
            if (text[i] === '\r') i++
            if (text[i] === '\t') {
                i++
                if (i < text.length) continue
                row.push('')  // file ends with a tab
            }
            i++  // newline
            if (row.length > 1 || row[0] !== '') rows.push(row)
            row = []
        }
        const fields = rows.shift() ?? []
        return {fields, data: rows.map(r => Object.fromEntries(fields.map((f, j) => [f, r[j] ?? ''])))}
    }
    const loadTSV = (url) => loadText(url).then(parseTSV)

    const traitFile = (trait, file) => `traits/${encodeURIComponent(trait)}/${file}`
    const traitUrl = (trait) => `trait.html?trait=${encodeURIComponent(trait)}`

    /** Number, or NaN if the string is empty or not a number. */
    const toNumber = (value) => (value === undefined || value === null || String(value).trim() === '') ? NaN : Number(value)

    const formatNumber = (value, digits = 3) => {
        const x = toNumber(value)
        if (Number.isNaN(x)) return String(value ?? '')
        if (Number.isInteger(x) && Math.abs(x) < 1e6) return String(x)
        if (x !== 0 && (Math.abs(x) < 1e-3 || Math.abs(x) >= 1e6)) return x.toExponential(digits - 1).replace('e-', 'e−').replace('e+', 'e')
        return x.toPrecision(digits)
    }


    // ----------------------------------------------------------------- colors

    const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

    const colorContext = document.createElement('canvas').getContext('2d', {willReadFrequently: true})
    const colorCache = new Map()

    /** Any CSS color -> [r, g, b] */
    const toRGB = (color) => {
        if (!colorCache.has(color)) {
            colorContext.fillStyle = '#888888'  // fallback for invalid colors
            colorContext.fillStyle = color
            colorContext.fillRect(0, 0, 1, 1)
            colorCache.set(color, [...colorContext.getImageData(0, 0, 1, 1).data.slice(0, 3)])
        }
        return colorCache.get(color)
    }

    /** Interpolate linearly between CSS colors: returns function (0..1) -> color */
    const colorScale = (colors) => {
        const stops = colors.map(toRGB)
        return (x) => {
            const position = Math.max(0, Math.min(1, x)) * (stops.length - 1)
            const i = Math.min(stops.length - 2, Math.floor(position))
            if (i < 0) return colors[0]
            const f = position - i
            return `rgb(${stops[i].map((c, j) => Math.round(c + (stops[i + 1][j] - c) * f)).join(',')})`
        }
    }

    const isDark = () => document.documentElement.dataset.theme === 'dark'

    /** Colors in config.json are made for light backgrounds. In dark mode, greys (incl. black and white) are inverted. */
    const themed = (color) => {
        if (!isDark()) return color
        const [r, g, b] = toRGB(color)
        if (Math.max(r, g, b) - Math.min(r, g, b) > 24) return color
        const [lo, hi] = [42, 235]
        const grey = Math.round(hi - (r + g + b) / 3 / 255 * (hi - lo))
        return `rgb(${grey},${grey},${grey})`
    }

    const treeTheme = () => ({
        ink: cssVar('--ink-2'), muted: cssVar('--muted'), faint: cssVar('--line-strong'),
        accent: cssVar('--accent'), background: cssVar('--surface'),
    })


    // ------------------------------------------------------------------ theme

    const themeListeners = []
    const storage = {  // storage may be blocked by the browser
        get: (key, area = 'localStorage') => {
            try {
                return JSON.parse(window[area].getItem(`mgwas:${key}`))
            } catch {
                return null
            }
        },
        set: (key, value, area = 'localStorage') => {
            try {
                window[area].setItem(`mgwas:${key}`, JSON.stringify(value))
            } catch { /* not essential */
            }
        },
    }
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = () => {
        const theme = storage.get('theme') ?? (systemDark.matches ? 'dark' : 'light')
        document.documentElement.dataset.theme = theme
        themeListeners.forEach(fn => fn())
    }
    applyTheme()
    systemDark.addEventListener('change', applyTheme)

    const initThemeButton = () => byId('theme-button').addEventListener('click', () => {
        storage.set('theme', isDark() ? 'light' : 'dark')
        applyTheme()
    })


    // ------------------------------------------------------ tooltip and toast

    let tooltip
    /** Show tooltip next to the cursor. */
    const showTooltip = (content, x, y) => {
        if (!tooltip) {
            tooltip = el('div.tooltip', {role: 'tooltip'})
            document.body.append(tooltip)
        }
        tooltip.replaceChildren(...[content].flat())
        tooltip.hidden = false
        const {width, height} = tooltip.getBoundingClientRect()
        const left = x + 14 + width > innerWidth - 8 ? x - width - 14 : x + 14
        const top = y + 14 + height > innerHeight - 8 ? y - height - 14 : y + 14
        tooltip.style.left = `${Math.max(8, left)}px`
        tooltip.style.top = `${Math.max(8, top)}px`
    }
    const hideTooltip = () => {
        if (tooltip) tooltip.hidden = true
    }
    /** Attach a tooltip to an element. createContent returns nodes. */
    const addTooltip = (element, createContent) => {
        element.addEventListener('pointermove', (e) => showTooltip(createContent(), e.clientX, e.clientY))
        element.addEventListener('pointerleave', hideTooltip)
        return element
    }

    let toastTimeout
    const toast = (message) => {
        document.querySelector('.toast')?.remove()
        document.body.append(el('div.toast', {role: 'status'}, message))
        clearTimeout(toastTimeout)
        toastTimeout = setTimeout(() => document.querySelector('.toast')?.remove(), 2500)
    }

    const copyToClipboard = async (text) => {
        if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text)
        // the clipboard API requires https
        const area = el('textarea', {style: 'position:fixed;left:-9999px'})
        area.value = text
        document.body.append(area)
        area.select()
        const success = document.execCommand('copy')
        area.remove()
        if (!success) throw new Error('Copying failed')
    }

    const download = (blob, filename) => {
        const url = URL.createObjectURL(blob)
        el('a', {href: url, download: filename.replace(/[^\w.+-]+/g, '_')}).click()
        setTimeout(() => URL.revokeObjectURL(url), 10000)
    }

    /** Replace the page content with an error message. */
    const fatal = (error) => {
        console.error(error)
        const local = location.protocol === 'file:'
        document.querySelector('main').replaceChildren(el('div.fatal', {},
            el('h2', {}, local ? 'This page needs a web server' : 'Something went wrong'),
            el('p', {}, local
                ? 'Browsers do not allow pages opened from the file system to load data. Run this command in the output folder, then open http://localhost:8000/overview.html:'
                : String(error.message ?? error)),
            local ? el('pre', {}, 'python3 -m http.server') : null))
    }

    /** Table of metadata: [[key, value], ...] */
    const infoTable = (entries) => el('table.info-table', {}, el('tbody', {}, entries.map(([key, value]) => {
        // "38.8 / 38.8 / 38.8" -> "38.8 ×3"
        const parts = String(value).split(' / ')
        const repeated = parts.length > 1 && parts.every(p => p === parts[0])
        return el('tr', {}, el('th', {scope: 'row'}, key), el('td', {},
            richText(repeated ? parts[0] : value),
            repeated ? el('span.repeat', {title: `This value is repeated ${parts.length} times`}, ` ×${parts.length}`) : null))
    })))

    return {
        el, byId, richText, loadJSON, loadText, loadTSV, parseTSV, traitFile, traitUrl, toNumber, formatNumber,
        toRGB, colorScale, isDark, themed, treeTheme, storage, initThemeButton,
        onThemeChange: (fn) => themeListeners.push(fn),
        showTooltip, hideTooltip, addTooltip, toast, copyToClipboard, download, fatal, infoTable,
    }
})()
