"use strict"

/**
 * Overview of all traits: dendrogram, scores and metadata.
 *
 * Only the visible rows exist in the DOM, and the tree is drawn on a canvas of the size of the viewport.
 * This way, the page stays responsive with tens of thousands of traits.
 */
const {el, byId, toNumber, formatNumber} = App

const ROW_HEIGHT = 20
const TREE_ORDER = 'Dendrogram'

/** Symbols of the scores (in addition to color), in the order of config.json. */
const MARKERS = ['circle', 'diamond', 'star', 'triangle', 'square', 'hexagon']
const marker = (index, x, y, size, color) => {
    const vertices = PhyloTree.SHAPES[MARKERS[index % MARKERS.length]]
    const style = {fill: color, stroke: 'var(--surface)', 'stroke-width': 1}
    return vertices
        ? el('svg:polygon', {points: vertices.map(([a, b]) => `${x + a * size * 1.2},${y + b * size * 1.2}`).join(' '), ...style})
        : el('svg:circle', {cx: x, cy: y, r: size, ...style})
}

const main = async () => {
    const [config, summary, treeData] = await Promise.all([
        App.loadJSON('app/config.json'),
        App.loadTSV('summary.tsv'),
        App.loadJSON('overview_tree.json').catch(() => null),  // missing if there is only one trait or in old datasets
    ])

    // if there is only one trait, skip the overview
    if (summary.data.length === 1) return location.replace(App.traitUrl(summary.data[0]['Trait']))

    // --------------------------------------------------------------- data

    const traits = summary.data.map(row => ({name: row['Trait'], row}))
    const byName = new Map(traits.map(t => [t.name, t]))
    const scores = Object.entries(config.scores)
        .filter(([key]) => summary.fields.includes(key))
        .map(([key, value]) => ({key, ...value, plain: el('span', {html: value.legend}).textContent}))
    const infoColumns = summary.fields.filter(f => f !== 'Trait' && !scores.some(s => s.key === f)
        && summary.data.some(row => row[f] !== ''))
    for (const trait of traits) {
        trait.scores = scores.map(s => toNumber(trait.row[s.key]))
        trait.text = summary.fields.map(f => trait.row[f]).join('\n').toLowerCase()
    }

    // scores to x-axis
    const isLog = treeData ? treeData.scores_x_scale === 'manhattan' : Boolean(config.legend_info)
    const allScores = traits.flatMap(t => t.scores).filter(x => !Number.isNaN(x))
    const minPositive = allScores.reduce((a, b) => b > 0 && b < a ? b : a, 1)
    // zeros are very small values that were rounded: place them beyond all others (see replace_zeros in plotting.py)
    const zero = Math.max(Math.min(minPositive / 10, 1e-16), Number.MIN_VALUE)
    const transform = isLog ? (x) => -Math.log10(x > 0 ? x : zero) : (x) => x
    const axisMax = allScores.reduce((a, x) => Math.max(a, transform(x)), isLog ? 1 : 0) || 1

    // --------------------------------------------------------------- tree

    const listCard = byId('list-card')
    let tree = null
    if (treeData) {
        const heightScales = {
            linear: null,
            squareroot: Math.sqrt,
            log: (h) => Math.log1p(h * 99) / Math.log(100),
            symlog: (h) => Math.log1p(h * 99) / Math.log(100),
        }
        tree = new PhyloTree(byId('tree-layer'), {
            newick: treeData.newick, layout: 'Rectangular', rowHeight: ROW_HEIGHT, showLabels: false, interactive: false,
            padding: 10, nodeSize: 0, heightScale: heightScales[treeData.dendrogram_x_scale] ?? null, theme: App.treeTheme,
        })
        tree.leafNames.forEach((name, i) => {
            if (byName.has(name)) byName.get(name).treeIndex = i
        })
        byId('tree-title').textContent = 'Dendrogram'
        byId('download-plot').hidden = false
    }

    // --------------------------------------------------------------- state

    const saved = App.storage.get(`overview:${location.pathname}`, 'sessionStorage') ?? {}
    const selected = new Set((saved.selected ?? []).filter(n => byName.has(n)))
    let rows = []  // visible traits in display order
    let active = null  // trait under the cursor

    const saveState = () => App.storage.set(`overview:${location.pathname}`, {
        selected: [...selected], scroll: scroller.scrollTop,
        search: search.value, sort: sort.value, threshold: threshold.value, thresholdColumn: thresholdColumn.value,
        infoColumn: infoColumn.value,
    }, 'sessionStorage')

    // ----------------------------------------------------------- controls

    const search = byId('search'), sort = byId('sort'), infoColumn = byId('info-column')
    const threshold = byId('threshold'), thresholdColumn = byId('threshold-column')
    const scroller = byId('scroller')

    const option = (value, text = value) => el('option', {value}, text)
    sort.append(
        option(TREE_ORDER, tree ? 'Dendrogram' : 'Default'),
        option('Trait', 'Trait name'),
        el('optgroup', {label: 'Scores'}, scores.map(s => option(s.key, s.plain))),
        el('optgroup', {label: 'Metadata'}, infoColumns.map(c => option(c))),
    )
    thresholdColumn.append(...scores.map(s => option(s.key, s.plain)))
    byId('threshold-field').hidden = !scores.length
    infoColumn.append(option('', 'nothing'), ...infoColumns.map(c => option(c)))

    // by default, show the most complete column that looks like a description (e.g. compound names)
    const completeness = (column) => summary.data.filter(row => row[column] !== '').length
    const defaultInfo = infoColumns
        .filter(c => /name|description|annotation/i.test(c))
        .sort((a, b) => completeness(b) - completeness(a))[0] ?? ''

    const restore = (element, value) => {
        element.value = value ?? ''
        if (element.selectedIndex === -1) element.selectedIndex = 0
    }
    restore(search, saved.search)
    restore(sort, saved.sort)
    restore(threshold, saved.threshold)
    restore(thresholdColumn, saved.thresholdColumn ?? scores[scores.length - 1]?.key)
    restore(infoColumn, saved.infoColumn ?? defaultInfo)

    // ------------------------------------------------------------- filter

    const compare = (key) => (a, b) => {
        const [x, y] = [a.row[key], b.row[key]]
        const [p, q] = [toNumber(x), toNumber(y)]
        if (x === '' || y === '') return (x === '') - (y === '')
        if (Number.isNaN(p) || Number.isNaN(q)) return x.localeCompare(y, undefined, {numeric: true})
        return p - q
    }

    const update = () => {
        App.hideTooltip()
        tree?.hover(null)
        const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
        const max = toNumber(threshold.value)
        const scoreIndex = scores.findIndex(s => s.key === thresholdColumn.value)
        rows = traits.filter(t => words.every(w => t.text.includes(w))
            && (Number.isNaN(max) || scoreIndex === -1 || t.scores[scoreIndex] <= max))

        const showTree = Boolean(tree) && sort.value === TREE_ORDER
        listCard.classList.toggle('no-tree', !showTree)
        if (showTree) {
            rows.sort((a, b) => a.treeIndex - b.treeIndex)
            const names = new Set(rows.map(t => t.name))
            tree.options.filter = names.size === traits.length ? null : (leaf) => names.has(leaf.name)
        } else if (sort.value === TREE_ORDER) {
            // summary.tsv is sorted like the dendrogram, but from bottom to top
            rows.reverse()
        } else {
            rows.sort(compare(sort.value))
        }
        rows.forEach((t, i) => t.index = i)

        byId('trait-count').textContent = rows.length === traits.length
            ? `${traits.length} traits` : `${rows.length} of ${traits.length} traits`
        byId('sizer').style.height = `${Math.max(1, rows.length) * ROW_HEIGHT}px`
        layout()
    }

    // ------------------------------------------------------------- render

    let scoresWidth = 200
    const scoreX = (value) => 8 + transform(value) / axisMax * (scoresWidth - 16)
    let ticks = []

    /** Recalculate everything that depends on the size of the window. */
    const layout = () => {
        scoresWidth = byId('axis').clientWidth
        const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].find(s => axisMax / s <= 7) ?? axisMax
        ticks = Array.from({length: Math.floor(axisMax / step + 1e-9) + 1}, (_, i) => i * step)
        byId('axis').replaceChildren(...ticks.map(t => {
            const label = isLog && t > 0 ? el('span', {}, '10', el('sup', {}, `−${formatNumber(t, 1)}`)) : el('span', {}, isLog ? '1' : formatNumber(t, 2))
            label.style.left = `${8 + t / axisMax * (scoresWidth - 16)}px`
            return label
        }))
        tree?.setOptions({width: byId('tree-layer').clientWidth, height: scroller.clientHeight})
        renderedRange = ''
        render()
        drawMinimap()
    }

    const createRow = (trait) => {
        const middle = ROW_HEIGHT / 2
        const known = trait.scores.filter(x => !Number.isNaN(x)).map(scoreX)
        const plot = el('svg:svg', {width: scoresWidth, height: ROW_HEIGHT},
            ticks.map(t => {
                const x = 8 + t / axisMax * (scoresWidth - 16)
                return el('svg:line', {x1: x, x2: x, y1: 0, y2: ROW_HEIGHT, stroke: 'var(--line)'})
            }),
            known.length > 1 ? el('svg:line', {
                x1: Math.min(...known), x2: Math.max(...known), y1: middle, y2: middle, stroke: 'var(--line-strong)', 'stroke-width': 1.5
            }) : null,
            trait.scores.map((x, i) => Number.isNaN(x) ? null : marker(i, scoreX(x), middle, 4, scores[i].color)))
        const info = infoColumn.value ? [...new Set(trait.row[infoColumn.value].split(' / '))].join(' / ') : ''
        return el('div.row', {
                role: 'option', id: `row-${trait.index}`, 'data-index': trait.index, 'aria-selected': String(selected.has(trait.name)),
                style: `top:${trait.index * ROW_HEIGHT}px;height:${ROW_HEIGHT}px`
            },
            plot,
            el('div.name', {}, el('a', {href: App.traitUrl(trait.name), tabindex: -1}, trait.name), info ? el('span', {}, info) : null))
    }

    let renderedRange = ''
    const render = () => {
        const first = Math.max(0, Math.floor(scroller.scrollTop / ROW_HEIGHT) - 5)
        const last = Math.min(rows.length, Math.ceil((scroller.scrollTop + scroller.clientHeight) / ROW_HEIGHT) + 5)
        if (renderedRange !== `${first}-${last}`) {
            renderedRange = `${first}-${last}`
            byId('rows').replaceChildren(...(rows.length
                ? rows.slice(first, last).map(createRow)
                : [el('p.empty', {}, 'No trait matches these filters.')]))
            markActive()
        }
        tree?.setOffset(scroller.scrollTop)
    }

    const refreshRows = () => {
        renderedRange = ''
        render()
    }

    const minimap = byId('minimap')
    const bestScore = (trait) => {
        const value = trait.scores[scores.length - 1]
        return Number.isNaN(value) || value === undefined ? 0 : isLog ? transform(value) / axisMax : 1 - value / axisMax
    }
    const drawMinimap = () => {
        const ratio = devicePixelRatio || 1
        const [w, h] = [28, scroller.clientHeight]
        minimap.width = w * ratio
        minimap.height = h * ratio
        const ctx = minimap.getContext('2d')
        ctx.scale(ratio, ratio)
        const css = getComputedStyle(document.documentElement)
        const visible = scroller.clientHeight / ROW_HEIGHT / Math.max(1, rows.length)
        // several traits may share a pixel: show the best
        const lines = Math.min(h, rows.length)
        const best = new Float32Array(Math.max(1, Math.ceil(lines)))
        const isSelected = new Set()
        rows.forEach((trait, i) => {
            const line = Math.floor(i / rows.length * lines)
            best[line] = Math.max(best[line], bestScore(trait))
            if (selected.has(trait.name)) isSelected.add(line)
        })
        best.forEach((value, line) => {
            const y = line / lines * h
            const height = Math.max(1, h / lines - 0.5)
            if (isSelected.has(line)) {
                ctx.fillStyle = '#f5b925'
                ctx.fillRect(0, y, w, Math.max(2, height))
            }
            ctx.fillStyle = scores[scores.length - 1]?.color ?? 'grey'
            ctx.fillRect(2, y, value * (w - 4), height)
        })
        if (visible < 1) {
            ctx.fillStyle = css.getPropertyValue('--hover')
            ctx.strokeStyle = css.getPropertyValue('--accent')
            ctx.lineWidth = 1.5
            const y = scroller.scrollTop / ROW_HEIGHT / rows.length * h
            const box = [1, clampNumber(y, 1, h - 6), w - 2, Math.max(5, visible * h)]
            ctx.fillRect(...box)
            ctx.strokeRect(...box)
        }
    }
    const clampNumber = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
    const scrollToMinimap = (event) => {
        const box = minimap.getBoundingClientRect()
        const fraction = (event.clientY - box.top) / box.height
        scroller.scrollTop = fraction * rows.length * ROW_HEIGHT - scroller.clientHeight / 2
    }
    minimap.addEventListener('pointerdown', (event) => {
        minimap.setPointerCapture(event.pointerId)
        scrollToMinimap(event)
    })
    minimap.addEventListener('pointermove', (event) => event.buttons && scrollToMinimap(event))

    // ------------------------------------------------------------ details

    const showDetails = (trait) => {
        const {row, name} = trait
        byId('trait-info').replaceChildren(
            el('header', {}, el('h2', {}, name), el('a.btn.small.primary', {href: App.traitUrl(name)}, 'Open')),
            el('dl.stats', {}, scores.map((s, i) => el('div', {},
                el('dt', {}, el('svg:svg', {width: 11, height: 11}, marker(i, 5.5, 5.5, 4, s.color)), el('span', {html: s.legend})),
                el('dd', {}, formatNumber(row[s.key]) || '–')))),
            App.infoTable(summary.fields
                .filter(f => f !== 'Trait' && row[f] !== '' && !scores.some(s => s.key === f))
                .map(f => [f, Number.isNaN(toNumber(row[f])) ? row[f] : formatNumber(row[f], 4)])))
        byId('trait-info').scrollTop = 0
    }

    const markActive = () => {
        document.querySelector('.row.active')?.classList.remove('active')
        const element = active && byId(`row-${active.index}`)
        element?.classList.add('active')
        if (element) scroller.setAttribute('aria-activedescendant', element.id)
        else scroller.removeAttribute('aria-activedescendant')
    }

    const setActive = (trait) => {
        if (trait === active) return
        active = trait
        if (trait) showDetails(trait)
        markActive()
    }

    // ---------------------------------------------------------- selection

    const selectionChanged = () => {
        for (const row of document.querySelectorAll('.row')) {
            row.setAttribute('aria-selected', String(selected.has(rows[row.dataset.index].name)))
        }
        byId('selection').hidden = selected.size === 0
        byId('selection-count').textContent = String(selected.size)
        const shown = [...selected].slice(0, 200)
        byId('selection-list').replaceChildren(
            ...shown.map(name => el('button', {type: 'button', title: 'Remove from selection', onclick: () => toggle([name], false)}, name)),
            selected.size > shown.length ? `and ${selected.size - shown.length} more` : '')
        drawMinimap()
        saveState()
    }

    /** Select or deselect traits. By default, select them unless all are selected already. */
    const toggle = (names, on = !names.every(n => selected.has(n))) => {
        names.forEach(n => on ? selected.add(n) : selected.delete(n))
        selectionChanged()
    }

    byId('copy-button').addEventListener('click', () => App.copyToClipboard([...selected].join('\t'))
        .then(() => App.toast(`Copied ${selected.size} trait names`), () => App.toast('Copying failed')))
    byId('deselect-button').addEventListener('click', () => toggle([...selected], false))

    // ------------------------------------------------------------- events

    /** Internal node of the dendrogram under the cursor. */
    const cladeAt = (event) => {
        if (!tree || listCard.classList.contains('no-tree')) return null
        const box = byId('tree-layer').getBoundingClientRect()
        if (event.clientX > box.right) return null
        const node = tree.hitTest(event.clientX - box.left, event.clientY - box.top)
        return node?.children.length ? node : null
    }

    const rowsElement = byId('rows')
    rowsElement.addEventListener('pointermove', (event) => {
        const clade = cladeAt(event)
        tree?.hover(clade)
        if (clade) {
            App.showTooltip(`Cluster of ${clade.size} traits. Click to select.`, event.clientX, event.clientY)
        } else {
            App.hideTooltip()
        }
        const row = event.target.closest('.row')
        if (row) setActive(rows[row.dataset.index])
    })
    rowsElement.addEventListener('pointerleave', () => {
        tree?.hover(null)
        App.hideTooltip()
    })
    rowsElement.addEventListener('click', (event) => {
        if (event.target.closest('a')) return
        const row = event.target.closest('.row')
        const clade = cladeAt(event)
        if (clade) toggle(clade.leaves.map(l => l.name))
        else if (row) toggle([rows[row.dataset.index].name])
    })
    rowsElement.addEventListener('auxclick', (event) => {
        // middle click anywhere on the row opens the trait in a new tab
        const row = event.target.closest('.row')
        if (event.button !== 1 || !row || event.target.closest('a')) return
        window.open(App.traitUrl(rows[row.dataset.index].name), '_blank')
    })

    scroller.addEventListener('scroll', () => {
        render()
        drawMinimap()
    }, {passive: true})
    scroller.addEventListener('keydown', (event) => {
        const page = Math.floor(scroller.clientHeight / ROW_HEIGHT) - 1
        const steps = {ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -Infinity, End: Infinity}
        if (event.key in steps && rows.length) {
            event.preventDefault()
            const current = active && rows[active.index] === active ? active.index : -1
            const trait = rows[clampNumber(current + steps[event.key], 0, rows.length - 1)]
            const top = trait.index * ROW_HEIGHT
            if (top < scroller.scrollTop) scroller.scrollTop = top
            if (top + ROW_HEIGHT > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + ROW_HEIGHT - scroller.clientHeight
            render()
            setActive(trait)
        } else if (event.key === ' ' && active) {
            event.preventDefault()
            toggle([active.name])
        } else if (event.key === 'Enter' && active) {
            location.href = App.traitUrl(active.name)
        }
    })
    document.addEventListener('keydown', (event) => {
        const typing = event.target.matches('input, select')
        if (event.key === '/' && !typing) {
            event.preventDefault()
            search.focus()
        } else if (event.key === 'Escape' && !typing) {
            toggle([...selected], false)
        }
    })

    const onFilter = () => {
        scroller.scrollTop = 0
        active = null
        update()
        saveState()
    }
    for (const element of [search, sort, threshold, thresholdColumn]) element.addEventListener('input', onFilter)
    infoColumn.addEventListener('input', () => {
        refreshRows()
        saveState()
    })
    new ResizeObserver(layout).observe(scroller)
    window.addEventListener('pagehide', saveState)
    App.onThemeChange(() => {
        tree?.draw()
        drawMinimap()
    })

    // ------------------------------------------------------------- legend

    byId('legend').append(...scores.map((s, i) => el('span', {},
        el('svg:svg', {width: 12, height: 12}, marker(i, 6, 6, 4.5, s.color)), el('span', {html: s.legend}))))
    if (config.legend_url) {
        byId('legend-link').href = config.legend_url
        byId('legend-link').hidden = false
    }
    if (config.legend_info) {
        byId('legend-info').innerHTML = config.legend_info + (isLog ? ' Further right means more significant.' : '')
        byId('legend-info').hidden = false
    }

    update()
    scroller.scrollTop = saved.scroll ?? 0
    selectionChanged()
}

App.initThemeButton()
main().catch(App.fatal)
