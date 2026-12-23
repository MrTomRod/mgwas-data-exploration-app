"use strict"

/** Detailed view of one trait: tree, associated genes and values. */
const {el, byId, toNumber, formatNumber} = App

const GROUPS = ['g+t+', 'g+t-', 'g+t?', 'g-t+', 'g-t-', 'g-t?']
const MAX_ROWS = 500  // genes in table, before clicking on "show all"
const MAX_COLUMNS = 150  // genes in coverage matrix, before clicking on "show all"

/** Fill in a template, similar to Python's str.format: format('Hi {name}', {name: 'Jim'}) -> 'Hi Jim' */
const format = (template, values) => String(template).replace(/\{([\w-]+)\}/g, (_, key) => {
    if (typeof values[key] !== 'string') throw new Error(`Unknown key {${key}} in link-config. Available: ${Object.keys(values).join(', ')}`)
    return values[key]
})

const swatch = (color) => el('span.swatch', {style: `background:${color}`})


// --------------------------------------------------------------------- data

/**
 * Load all files that belong to a trait.
 *
 * @returns {Promise<Object>}
 *   config, meta      content of config.json and meta.json
 *   genes             {fields, data}: result.tsv
 *   isBinary          is there a binary trait?
 *   isNumeric         is there a numeric trait?
 *   isGeneList        does the coverage matrix contain gene identifiers (or just counts)?
 *   geneNames         [str]: genes in the coverage matrix
 *   infoFields        [str]: columns of isolate_info.tsv
 *   isolates          [{name, trait: true|false|null, value: float|NaN, info: {}, genes: {gene: [str]}, counts: {gene: str}}]
 */
const loadTrait = async (trait) => {
    const [config, meta, genes, values, matrix, isolateInfo] = await Promise.all([
        App.loadJSON('app/config.json'),
        App.loadJSON(App.traitFile(trait, 'meta.json')),
        App.loadTSV(App.traitFile(trait, 'result.tsv')),
        App.loadTSV(App.traitFile(trait, 'values.tsv')),
        App.loadTSV(App.traitFile(trait, 'coverage-matrix.tsv')),
        App.loadTSV('isolate_info.tsv').catch(() => null),  // optional
    ])
    const isBinary = values.fields.includes('binary')
    const isNumeric = values.fields.includes('numeric')
    const isGeneList = meta['genes-content-type'] === 'gene-list'
    const sanitize = config['table-config']['sanitize-genes']
    const isolateColumn = matrix.fields[0]
    const geneNames = matrix.fields.slice(1)

    const valuesByIsolate = new Map(values.data.map(row => [row['isolate'], row]))
    const infoByIsolate = new Map((isolateInfo?.data ?? []).map(row => [row[isolateInfo.fields[0]], row]))

    const isolates = matrix.data.map(row => {
        const name = row[isolateColumn]
        const value = valuesByIsolate.get(name)
        const isolate = {
            name,
            trait: {true: true, false: false}[value?.binary?.toLowerCase()] ?? null,
            value: toNumber(value?.numeric),
            info: infoByIsolate.get(name) ?? {},
            genes: {}, counts: {},
        }
        for (const gene of geneNames) {
            const cell = row[gene]
            if (isGeneList) {
                // 'gnl|extdb|gene_1, gnl|extdb|gene_2' -> ['gene_1', 'gene_2']
                const list = cell === '' ? [] : cell.split(',').map(g => g.trim())
                isolate.genes[gene] = sanitize ? list.map(g => g.split('|').pop()) : list
                isolate.counts[gene] = String(list.length)
            } else {
                isolate.counts[gene] = cell
            }
        }
        return isolate
    })

    return {
        config, meta, genes, isBinary, isNumeric, isGeneList, geneNames, isolates,
        infoFields: isolateInfo?.fields.slice(1) ?? [],
    }
}

const hasGene = (isolate, gene) => !['', '0', '0.0'].includes(isolate.counts[gene] ?? '')

/** Assign isolates to groups: {'g+t+': [isolate], ...} */
const groupIsolates = (isolates, gene) => {
    const groups = Object.fromEntries(GROUPS.map(g => [g, []]))
    for (const isolate of isolates) {
        const g = hasGene(isolate, gene) ? 'g+' : 'g-'
        const t = isolate.trait === null ? 't?' : isolate.trait ? 't+' : 't-'
        groups[g + t].push(isolate)
    }
    return groups
}

const listIsolates = (isolates, max = 10) => isolates.slice(0, max).map(i => el('div', {}, i.name))
    .concat(isolates.length > max ? [el('div', {}, `and ${isolates.length - max} more`)] : [])


// --------------------------------------------------------------------- tree

/** Create the tree and its controls. Returns the function that updates it when a gene is selected. */
const createTree = async (data, trait, onClickLeaf) => {
    const {config, isolates, isBinary, isNumeric} = data
    const treeConfig = config['tree-config']
    const bars = treeConfig['metadata-bars']
    const container = byId('tree')

    let tree
    const settings = App.storage.get('tree') ?? {}
    const heightFor = (layout, n) => {
        const base = treeConfig['height'] ?? 400
        if (layout === 'Hierarchical') return base
        if (layout === 'Rectangular' || layout === 'Diagonal') return Math.min(1000, Math.max(base, n * 15 + 80))
        return Math.min(760, Math.max(base, container.clientWidth))
    }
    try {
        const newick = await App.loadText('tree.nwk')
        const layout = settings.layout ?? treeConfig['type']
        tree = new PhyloTree(container, {
            newick, layout, height: heightFor(layout, 0), theme: App.treeTheme, onClickLeaf,
            ladderize: settings.ladderize ?? false,
            showLabels: settings.showLabels ?? true,
            useLengths: settings.useLengths ?? true,
            onHover: (hit) => {
                if (!hit) return App.hideTooltip()
                const content = hit.leaf
                    ? [el('b', {}, hit.leaf), ...hit.tracks.map(t => el('div', {}, swatch(t.colour), `${t.label}: ${t.text}`))]
                    : cladeTooltip(hit.clade)
                App.showTooltip(content, hit.x, hit.y)
            },
        })
    } catch (error) {
        console.error(error)
        container.replaceChildren(el('p.empty', {}, `The tree cannot be shown. ${error.message}`))
        document.querySelectorAll('#tree-card .card-header > .btn-group, #tree-card .card-header > label').forEach(e => e.remove())
        return () => null
    }

    // values that do not depend on the selected gene
    const byName = new Map(isolates.map(i => [i.name, i]))
    const numbers = isolates.map(i => i.value).filter(x => !Number.isNaN(x))
    const [min, max] = [Math.min(...numbers), Math.max(...numbers)]
    const scale = App.colorScale(treeConfig['color-scale'])
    let currentGene = null

    const cladeTooltip = ({name, leaves, collapsed}) => {
        const known = leaves.map(l => byName.get(l)).filter(Boolean)
        const lines = [el('b', {}, `${name ? name + ': ' : ''}${leaves.length} isolates`),
            el('div', {}, `with gene: ${known.filter(i => hasGene(i, currentGene)).length}`)]
        if (isBinary) lines.push(el('div', {}, `with trait: ${known.filter(i => i.trait).length}`))
        lines.push(el('div', {}, collapsed ? 'Click to expand' : 'Click to collapse'))
        return lines
    }

    const update = (gene) => {
        currentGene = gene
        const leafStyles = {}
        const geneTrack = {label: 'gene', values: {}}
        const traitTrack = {label: 'trait', values: {}}
        const valueTrack = {label: 'value', values: {}}
        for (const isolate of isolates) {
            const g = hasGene(isolate, gene) ? 'g+' : 'g-'
            const t = isolate.trait === null ? 't?' : isolate.trait ? 't+' : 't-'
            const leaf = treeConfig['leaf-nodes'][g]
            leafStyles[isolate.name] = {shape: leaf.shape, fillColour: App.themed(leaf.fillColour)}
            geneTrack.values[isolate.name] = {colour: App.themed(bars[g].colour), text: bars[g].label}
            traitTrack.values[isolate.name] = {colour: App.themed(bars[t].colour), text: bars[t].label}
            if (!Number.isNaN(isolate.value)) {
                valueTrack.values[isolate.name] = {
                    colour: scale(max > min ? (isolate.value - min) / (max - min) : 0.5), text: formatNumber(isolate.value)
                }
            }
        }
        tree.setData({leafStyles, tracks: [geneTrack, isBinary && traitTrack, isNumeric && valueTrack].filter(Boolean)})

        const entry = (title, keys) => el('span', {}, el('span.muted', {}, title),
            keys.map(key => el('span', {}, swatch(App.themed(bars[key].colour)), bars[key].label)))
        const stops = Array.from({length: 7}, (_, i) => scale(i / 6)).join(',')
        byId('tree-legend').replaceChildren(...[
            entry('gene', ['g+', 'g-']),
            isBinary && entry('trait', ['t+', 't-', 't?']),
            isNumeric && numbers.length && el('span', {}, el('span.muted', {}, 'value'), formatNumber(min),
                el('span.gradient', {style: `background:linear-gradient(90deg,${stops})`}), formatNumber(max)),
        ].filter(Boolean))
    }

    // controls
    const saveSettings = () => {
        const {layout, ladderize, showLabels, useLengths} = tree.options
        App.storage.set('tree', {layout, ladderize, showLabels, useLengths})
    }
    const resize = () => tree.resize(container.clientWidth, heightFor(tree.options.layout, tree.display.tips.length))
    const layoutSelect = byId('tree-layout')
    layoutSelect.append(...PhyloTree.LAYOUTS.map(l => el('option', {value: l}, l)))
    layoutSelect.value = tree.options.layout
    layoutSelect.addEventListener('change', () => {
        tree.setOptions({layout: layoutSelect.value, height: heightFor(layoutSelect.value, tree.display.tips.length)})
        saveSettings()
    })
    for (const [id, key] of [['tree-ladderize', 'ladderize'], ['tree-labels', 'showLabels'], ['tree-lengths', 'useLengths']]) {
        const button = byId(id)
        button.setAttribute('aria-pressed', String(tree.options[key]))
        button.addEventListener('click', () => {
            tree.setOptions({[key]: !tree.options[key]})
            button.setAttribute('aria-pressed', String(tree.options[key]))
            saveSettings()
        })
    }
    byId('tree-lengths').hidden = !tree.hasLengths
    byId('tree-zoom-in').addEventListener('click', () => tree.zoomBy(1.5))
    byId('tree-zoom-out').addEventListener('click', () => tree.zoomBy(1 / 1.5))
    byId('tree-reset').addEventListener('click', () => {
        tree.expandAll()
        tree.fit()
    })
    const filename = (extension) => `${trait}_${currentGene}_tree.${extension}`
    byId('tree-svg').addEventListener('click', () => App.download(new Blob([tree.toSVG()], {type: 'image/svg+xml'}), filename('svg')))
    byId('tree-png').addEventListener('click', async () => App.download(await tree.toPNG(), filename('png')))

    resize()
    new ResizeObserver(resize).observe(container.parentElement)
    update.highlight = (names) => tree.highlight(names)
    return update
}


// -------------------------------------------------------------------- plots

/** Black or white, whichever is easier to read on this color. */
const textColorOn = (color) => {
    const [r, g, b] = App.toRGB(color).map(c => (c / 255) ** 2.2)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#14181d' : '#ffffff'
}

/** Two bars: isolates with and without the gene, split by trait. */
const plotContingency = (groups, colors) => {
    const traitLabels = {'t+': 'trait present', 't-': 'trait absent', 't?': 'trait unclear'}
    const createBar = (g, title) => {
        const total = ['t+', 't-', 't?'].reduce((sum, t) => sum + groups[g + t].length, 0)
        const positive = groups[g + 't+'].length
        const known = positive + groups[g + 't-'].length
        return el('div', {},
            el('div.bar-label', {}, el('b', {}, `${title} (${total})`),
                el('span.muted', {}, known ? `${Math.round(positive / known * 100)}% have the trait` : '')),
            el(total ? 'div.bar' : 'div.bar.nothing', {}, ['t+', 't-', 't?'].filter(t => groups[g + t].length).map(t => {
                const isolates = groups[g + t]
                const color = App.themed(colors[g + t])
                return App.addTooltip(
                    el('span', {style: `flex:${isolates.length} 0 0;background:${color};color:${textColorOn(color)}`}, String(isolates.length)),
                    () => [el('b', {}, `${g}${t}: ${title.toLowerCase()}, ${traitLabels[t]}`), ...listIsolates(isolates)])
            })))
    }
    const used = ['t+', 't-', 't?'].filter(t => groups['g+' + t].length + groups['g-' + t].length)
    byId('contingency').replaceChildren(
        createBar('g+', 'Gene present'), createBar('g-', 'Gene absent'),
        el('div.legend', {}, used.map(t => el('span', {},
            el('span', {}, swatch(App.themed(colors['g+' + t])), swatch(App.themed(colors['g-' + t])), traitLabels[t])))))
}

/** Round numbers that cover the interval. */
const niceTicks = (min, max, count) => {
    const raw = (max - min) / count
    const magnitude = 10 ** Math.floor(Math.log10(raw))
    const step = [1, 2, 2.5, 5, 10].map(f => f * magnitude).find(s => s >= raw * 0.999)
    const start = Math.floor(min / step + 1e-9), end = Math.ceil(max / step - 1e-9)
    return Array.from({length: end - start + 1}, (_, i) => Number(((start + i) * step).toPrecision(12)))
}

/** Stacked histogram of the numeric values. */
const plotHistogram = (groups, colors, labels) => {
    const names = GROUPS.filter(g => groups[g].some(i => !Number.isNaN(i.value)))
    const all = names.flatMap(g => groups[g].map(i => i.value)).filter(x => !Number.isNaN(x))
    if (!all.length) {
        byId('histogram').replaceChildren(el('p.empty', {}, 'No numeric values'))
        byId('histogram-legend').replaceChildren()
        return
    }
    const min = Math.min(...all), max = Math.max(...all)
    const count = Math.min(30, Math.max(6, Math.round(Math.sqrt(all.length) * 1.6)))
    const edges = max > min ? niceTicks(min, max, count) : [min - 0.5, min + 0.5]
    const step = edges[1] - edges[0]
    const bins = edges.slice(0, -1).map(() => Object.fromEntries(names.map(g => [g, []])))
    for (const g of names) {
        for (const isolate of groups[g]) {
            if (Number.isNaN(isolate.value)) continue
            const i = Math.floor((isolate.value - edges[0]) / step + 1e-9)
            bins[Math.max(0, Math.min(bins.length - 1, i))][g].push(isolate)
        }
    }
    const totals = bins.map(bin => names.reduce((sum, g) => sum + bin[g].length, 0))
    const highest = Math.max(...totals)
    const yTicks = niceTicks(0, highest, 4).filter(Number.isInteger)
    const yMax = Math.max(highest, yTicks[yTicks.length - 1])

    const [width, height, left, right, top, bottom] = [380, 240, 34, 12, 8, 40]
    const x = (value) => left + (value - edges[0]) / (edges[edges.length - 1] - edges[0]) * (width - left - right)
    const y = (value) => height - bottom - value / yMax * (height - top - bottom)

    const svg = el('svg:svg', {viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Histogram of the numeric values'})
    for (const tick of yTicks) {
        svg.append(
            el('svg:line', {x1: left, x2: width - right, y1: y(tick), y2: y(tick), stroke: tick ? 'var(--line)' : 'var(--line-strong)'}),
            el('svg:text', {x: left - 6, y: y(tick) + 4, 'text-anchor': 'end'}, String(tick)))
    }
    const every = Math.ceil(edges.length / 7)
    edges.forEach((edge, i) => i % every || svg.append(
        el('svg:text', {x: x(edge), y: height - bottom + 16, 'text-anchor': 'middle'}, String(Number(edge.toPrecision(4))))))
    svg.append(
        el('svg:text', {x: (left + width - right) / 2, y: height - 5, 'text-anchor': 'middle'}, 'numerical value'),
        el('svg:text', {transform: `translate(10 ${(top + height - bottom) / 2}) rotate(-90)`, 'text-anchor': 'middle'}, 'isolates'))

    bins.forEach((bin, i) => {
        const x0 = x(edges[i]) + 1, barWidth = Math.max(1, x(edges[i + 1]) - x(edges[i]) - 2)
        let level = 0
        const bars = names.filter(g => bin[g].length).map(g => {
            const y0 = y(level), y1 = y(level += bin[g].length)
            return el('svg:rect', {x: x0, y: y1, width: barWidth, height: Math.max(1, y0 - y1 - 1), fill: colors[g], rx: 1})
        })
        // the target of the tooltip is larger than the bar
        const target = el('svg:rect', {x: x0 - 1, y: top, width: barWidth + 2, height: height - top - bottom, fill: 'transparent'})
        const column = el('svg:g', {}, bars, target)
        if (totals[i]) {
            App.addTooltip(column, () => [
                el('b', {}, `${formatNumber(edges[i], 4)} to ${formatNumber(edges[i + 1], 4)}`),
                ...names.filter(g => bin[g].length).map(g => el('div', {}, swatch(colors[g]), `${labels[g]}: ${bin[g].length}`)),
                ...listIsolates(names.flatMap(g => bin[g]), 8)])
        }
        svg.append(column)
    })
    byId('histogram').replaceChildren(svg)
    byId('histogram-legend').replaceChildren(...names.map(g => el('span', {}, el('span', {}, swatch(colors[g]), labels[g]))))
}


// ------------------------------------------------------------------- tables

/** Compare numbers numerically, strings alphabetically; missing values are always last. */
const comparator = (getValue, descending) => (a, b) => {
    const [x, y] = [getValue(a), getValue(b)]
    const missing = (v) => v === '' || v === null || v === undefined || Number.isNaN(v)
    if (missing(x) || missing(y)) return missing(x) - missing(y)
    const [p, q] = [toNumber(x), toNumber(y)]
    const order = Number.isNaN(p) || Number.isNaN(q) ? String(x).localeCompare(String(y), undefined, {numeric: true}) : p - q
    return descending ? -order : order
}

const createGenesTable = (data, onSelect) => {
    const {config, genes} = data
    const {fields} = genes
    const tableConfig = config['table-config']
    const geneField = 'Gene'
    const floats = new Set(tableConfig['float-cols'])
    const numeric = new Set(fields.filter(f => f !== geneField && genes.data.some(r => r[f] !== '')
        && genes.data.every(r => r[f] === '' || !Number.isNaN(toNumber(r[f])) || /^-?inf$|^nan$/i.test(r[f]))))
    const hidden = new Set(App.storage.get('hidden-columns') ?? tableConfig['default-hidden-cols'])
    const sort = {field: fields.includes('fq*ep') ? 'fq*ep' : 'fisher_q', descending: false}
    let selected = null
    let rows = []
    let showAll = false

    const render = () => {
        const words = byId('gene-search').value.toLowerCase().split(/\s+/).filter(Boolean)
        const visible = fields.filter(f => !hidden.has(f))
        rows = genes.data
            .filter(row => words.every(w => fields.some(f => !numeric.has(f) && row[f].toLowerCase().includes(w))))
            .sort(comparator(row => row[sort.field] ?? '', sort.descending))
        const shown = showAll ? rows : rows.slice(0, MAX_ROWS)

        byId('gene-count').textContent = rows.length === genes.data.length ? String(rows.length) : `${rows.length} of ${genes.data.length}`
        byId('genes').replaceChildren(
            el('thead', {}, el('tr', {}, visible.map(f => el(numeric.has(f) ? 'th.number' : 'th', {
                scope: 'col', 'aria-sort': sort.field === f ? (sort.descending ? 'descending' : 'ascending') : null
            }, el('button.sort', {
                type: 'button', onclick: () => {
                    sort.descending = sort.field === f && !sort.descending
                    sort.field = f
                    render()
                }
            }, f))))),
            el('tbody', {}, shown.map(row => el('tr', {
                'aria-selected': String(row[geneField] === selected), 'data-gene': row[geneField], onclick: (event) => {
                    if (!event.target.closest('a')) onSelect(row[geneField])
                }
            }, visible.map(f => el(numeric.has(f) ? 'td.number' : f === geneField ? 'td.gene' : 'td', {},
                floats.has(f) ? formatNumber(row[f]) : numeric.has(f) ? formatNumber(row[f], 4) : App.richText(row[f]))))),
                rows.length ? null : el('tr', {}, el('td.empty', {colspan: visible.length}, 'No genes found'))))
        byId('genes-wrapper').querySelector('.more')?.remove()
        if (shown.length < rows.length) {
            byId('genes-wrapper').append(el('div.more', {}, el('button.btn.small', {
                type: 'button', onclick: () => {
                    showAll = true
                    render()
                }
            }, `Show all ${rows.length} genes`)))
        }
    }

    byId('column-toggles').append(...fields.map(f => el('label', {}, el('input', {
        type: 'checkbox', checked: !hidden.has(f), onchange: (event) => {
            if (event.target.checked) hidden.delete(f)
            else hidden.add(f)
            App.storage.set('hidden-columns', [...hidden])
            render()
        }
    }), f)))
    document.addEventListener('click', (event) => {
        if (!event.target.closest('#column-menu')) byId('column-menu').open = false
    })
    byId('gene-search').addEventListener('input', render)
    byId('genes-wrapper').addEventListener('keydown', (event) => {
        const step = {ArrowDown: 1, ArrowUp: -1}[event.key]
        if (!step || !rows.length) return
        event.preventDefault()
        const current = rows.findIndex(r => r[geneField] === selected)
        onSelect(rows[Math.max(0, Math.min(rows.length - 1, current + step))][geneField])
    })
    render()

    return {
        first: () => rows[0]?.[geneField],
        select: (gene) => {
            selected = gene
            for (const row of byId('genes').querySelectorAll('tbody tr')) {
                const isSelected = row.dataset.gene === gene
                row.setAttribute('aria-selected', String(isSelected))
                if (!isSelected) continue
                // scroll within the table only, not the whole page
                const wrapper = byId('genes-wrapper')
                const headerHeight = byId('genes').tHead.offsetHeight
                if (row.offsetTop - headerHeight < wrapper.scrollTop) wrapper.scrollTop = row.offsetTop - headerHeight
                const bottom = row.offsetTop + row.offsetHeight
                if (bottom > wrapper.scrollTop + wrapper.clientHeight) wrapper.scrollTop = bottom - wrapper.clientHeight
            }
        },
    }
}

let popover = null
const closePopover = () => {
    popover?.remove()
    popover = null
}
const openPopover = (target, ...content) => {
    closePopover()
    popover = el('div.popover', {role: 'dialog'}, content)
    document.body.append(popover)
    const box = target.getBoundingClientRect()
    const {width, height} = popover.getBoundingClientRect()
    const below = box.bottom + 6 + height < innerHeight
    popover.style.left = `${Math.max(8, Math.min(innerWidth - width - 24, box.left)) + scrollX}px`
    popover.style.top = `${(below ? box.bottom + 6 : box.top - height - 6) + scrollY}px`
}
document.addEventListener('click', (event) => {
    if (!event.target.closest('.popover, td.count')) closePopover()
})
document.addEventListener('keydown', (event) => event.key === 'Escape' && closePopover())

const createMatrix = (data, onSelect, onHover) => {
    const {config, isolates, geneNames, infoFields, isBinary, isNumeric, isGeneList, genes} = data
    const selectable = new Set(genes.data.map(row => row['Gene']))
    const columns = [
        ...infoFields.map(f => ({title: f, get: (i) => i.info[f] ?? ''})),
        isBinary && {title: 'Binary', get: (i) => i.trait === null ? '' : String(i.trait), isTrait: true},
        isNumeric && {title: 'Numeric', get: (i) => i.value, isNumeric: true},
    ].filter(Boolean)
    // by default, sort by numeric value or class
    const sort = {title: columns.length ? columns[columns.length - 1].title : 'Isolate', descending: columns.length > 0}
    const bars = config['tree-config']['metadata-bars']
    let selected = null
    let marked = null
    let showAll = false

    const showGenes = (event, isolate, gene) => {
        const template = config['link-config']['single-gene']
        openPopover(event.currentTarget, el('h3', {}, `${gene} × ${isolate.name}`),
            el('ul', {}, isolate.genes[gene].map(g => el('li', {}, template ? el('a', {href: format(template, {gene: g})}, g) : g))))
    }

    const render = () => {
        closePopover()
        const getValue = sort.title === 'Isolate' ? (i) => i.name : columns.find(c => c.title === sort.title).get
        const rows = [...isolates].sort(comparator(getValue, sort.descending))
        const shownGenes = showAll ? geneNames : geneNames.slice(0, MAX_COLUMNS)
        if (selected && geneNames.includes(selected) && !shownGenes.includes(selected)) shownGenes.push(selected)

        const sortable = (title, vertical) => el(vertical ? 'th.vertical' : 'th', {
            scope: 'col', 'aria-sort': sort.title === title ? (sort.descending ? 'descending' : 'ascending') : null
        }, el('button.sort', {
            type: 'button', onclick: () => {
                sort.descending = sort.title === title && !sort.descending
                sort.title = title
                render()
            }
        }, title))

        byId('matrix').replaceChildren(
            el('thead', {}, el('tr', {}, sortable('Isolate'),
                shownGenes.map(gene => el('th.vertical', {scope: 'col', 'data-gene': gene}, el('button.sort', {
                    type: 'button', title: gene, disabled: !selectable.has(gene), onclick: () => onSelect(gene)
                }, gene))),
                columns.map(c => sortable(c.title)))),
            el('tbody', {}, rows.map(isolate => el('tr', {'data-isolate': isolate.name, onpointerenter: () => onHover([isolate.name])},
                el('th', {scope: 'row'}, isolate.name),
                shownGenes.map(gene => {
                    const present = hasGene(isolate, gene)
                    const count = isolate.counts[gene]
                    return el('td.count', {'data-gene': gene}, present && isGeneList
                        ? el('button.present', {type: 'button', onclick: (e) => showGenes(e, isolate, gene)}, count)
                        : el(present ? 'span.present' : 'span', {}, count || '0'))
                }),
                columns.map(c => el('td.info', {},
                    c.isTrait ? swatch(App.themed(bars[isolate.trait === null ? 't?' : isolate.trait ? 't+' : 't-'].colour)) : null,
                    c.isNumeric ? (Number.isNaN(isolate.value) ? '' : formatNumber(isolate.value)) : App.richText(c.get(isolate))))))))
        byId('matrix').tBodies[0].addEventListener('pointerleave', () => onHover([]))

        byId('matrix-hint').replaceChildren(`${isolates.length} isolates × ${geneNames.length} genes `,
            shownGenes.length < geneNames.length ? el('button.btn.small', {
                type: 'button', onclick: () => {
                    showAll = true
                    render()
                }
            }, `showing ${shownGenes.length}, show all`) : '')
        applySelection()
    }

    const applySelection = () => {
        for (const cell of byId('matrix').querySelectorAll('[data-gene]')) {
            cell.classList.toggle('selected', cell.dataset.gene === selected)
        }
        for (const row of byId('matrix').tBodies[0].rows) row.classList.toggle('marked', row.dataset.isolate === marked)
    }
    render()

    return {
        render,
        select: (gene) => {
            selected = gene
            const header = [...byId('matrix').tHead.rows[0].cells].find(c => c.dataset.gene === gene)
            if (!header) return geneNames.includes(gene) && render()
            applySelection()
            const wrapper = byId('matrix-wrapper')
            const offset = byId('matrix').tHead.rows[0].cells[0].offsetWidth
            if (header.offsetLeft - offset < wrapper.scrollLeft || header.offsetLeft + 30 > wrapper.scrollLeft + wrapper.clientWidth) {
                wrapper.scrollLeft = header.offsetLeft - offset - 40
            }
        },
        /** Mark an isolate and scroll to it. */
        mark: (name) => {
            marked = marked === name ? null : name
            applySelection()
            const row = [...byId('matrix').tBodies[0].rows].find(r => r.dataset.isolate === marked)
            if (!row) return
            const wrapper = byId('matrix-wrapper')
            wrapper.scrollTop = row.offsetTop - wrapper.clientHeight / 2
        },
    }
}


// --------------------------------------------------------------------- gene

/** Links to external tools for a gene, see link-config in config.json. */
const createLinks = (data, gene) => {
    const {config, isolates, isBinary, isGeneList} = data
    const templates = config['link-config']['many-genes']
    if (!isGeneList || !templates || !data.geneNames.includes(gene)) return []
    const lists = {'have-isolates': [], 'lack-isolates': [], 'all-genes': [], 'positive-genes': [], 'negative-genes': [], 'unclear-genes': []}
    for (const isolate of isolates) {
        const genes = isolate.genes[gene]
        lists[genes.length ? 'have-isolates' : 'lack-isolates'].push(isolate.name)
        lists['all-genes'].push(...genes)
        if (isBinary) lists[isolate.trait === null ? 'unclear-genes' : isolate.trait ? 'positive-genes' : 'negative-genes'].push(...genes)
    }
    const separator = config['link-config']['concat-string'] ?? '+'
    const context = {orthogene: gene}
    for (const [key, values] of Object.entries(lists)) context[key] = values.join(separator)
    return Object.entries(templates).map(([name, template]) => el('a.btn.small', {href: format(template, context)}, name))
}

const showGene = (data, gene) => {
    const row = data.genes.data.find(r => r['Gene'] === gene)
    const stats = ['fq*ep', 'fisher_q', 'empirical_p', 'odds_ratio', 'sensitivity', 'specificity'].filter(f => row[f] !== undefined && row[f] !== '')
    // all other text, e.g. annotations
    const texts = data.genes.fields.filter(f => f !== 'Gene' && row[f] !== '' && Number.isNaN(toNumber(row[f])) && !/^-?inf$|^nan$/i.test(row[f]))
    byId('gene-card').replaceChildren(
        el('div', {}, el('span.muted', {}, 'Selected gene'), el('h2', {}, gene), texts.map(f => el('p', {title: f}, App.richText(row[f])))),
        el('dl.stats', {}, stats.map(f => el('div', {}, el('dt', {}, f), el('dd', {}, formatNumber(row[f]))))))
    const links = createLinks(data, gene)
    if (links.length) byId('gene-card').append(el('div.links', {}, links))
}


// --------------------------------------------------------------------- main

const main = async () => {
    const params = new URLSearchParams(location.search)
    const trait = params.get('trait')
    if (!trait) throw new Error('No trait specified. The address of this page should look like this: trait.html?trait=<TRAIT>')
    document.title = `${trait} (Scoary2)`
    byId('trait-name').textContent = trait
    byId('download-genes').href = App.traitFile(trait, 'result.tsv')
    byId('download-coverage-matrix').href = App.traitFile(trait, 'coverage-matrix.tsv')
    byId('download-values').href = App.traitFile(trait, 'values.tsv')

    const data = await loadTrait(trait)
    const {config, meta, genes, isolates, isBinary, isNumeric} = data

    // metadata
    const {info, ...otherMeta} = meta
    byId('metadata-content').textContent = JSON.stringify(otherMeta, null, 2)
    if (info && Object.keys(info).length) {
        const entries = Object.entries(info)
        const card = byId('trait-info')
        card.hidden = false
        card.open = App.storage.get('trait-info-open') ?? false
        card.addEventListener('toggle', () => App.storage.set('trait-info-open', card.open))
        byId('trait-info-content').append(App.infoTable(entries))
        const plain = (value) => [...new Set(App.richText(value).textContent.split(' / '))].join(' / ')
        // show names and descriptions first
        const isName = ([key]) => /name|description|annotation/i.test(key)
        byId('trait-info-preview').textContent = [...entries.filter(isName), ...entries.filter(e => !isName(e))]
            .slice(0, 4).map(([key, value]) => `${key}: ${plain(value)}`).join('  ·  ')
    }

    // previous and next trait
    App.loadTSV('summary.tsv').then(({data: summary}) => {
        const names = summary.map(row => row['Trait']).reverse()  // same order as in the overview
        const index = names.indexOf(trait)
        for (const [id, name] of [['previous-trait', names[index - 1]], ['next-trait', names[index + 1]]]) {
            if (index === -1 || !name) continue
            byId(id).href = App.traitUrl(name)
            byId(id).title += `: ${name}`
            byId(id).removeAttribute('aria-disabled')
        }
        document.querySelectorAll('#overview-link').forEach(e => e.hidden = names.length < 2)
    }).catch(console.warn)

    byId('contingency-card').hidden = !isBinary
    byId('histogram-card').hidden = !isNumeric

    let currentGene = null
    let updateTree = null
    const select = (gene) => {
        currentGene = gene
        document.querySelectorAll('.gene-name').forEach(e => e.textContent = gene)
        table.select(gene)
        matrix.select(gene)
        showGene(data, gene)
        redraw()
        params.set('gene', gene)
        history.replaceState(null, '', `?${params}`)
    }
    const redraw = () => {
        if (!currentGene) return
        updateTree?.(currentGene)
        const groups = groupIsolates(isolates, currentGene)
        const bars = config['tree-config']['metadata-bars']
        if (isBinary) plotContingency(groups, config['colors'])
        if (isNumeric) {
            // without binary trait, there are only two groups: use the colors of the gene
            const colors = Object.fromEntries(GROUPS.map(g => [g, App.themed(isBinary ? config['colors'][g] : bars[g.slice(0, 2)].colour)]))
            const labels = Object.fromEntries(GROUPS.map(g => [g, isBinary ? g : `gene ${bars[g.slice(0, 2)].label}`]))
            plotHistogram(groups, colors, labels)
        }
    }

    const table = createGenesTable(data, select)
    const matrix = createMatrix(data, select, (names) => updateTree?.highlight?.(names))
    updateTree = await createTree(data, trait, matrix.mark)

    if (!genes.data.length) {
        byId('gene-card').replaceChildren(el('p.empty', {}, 'No gene is associated with this trait.'))
        return
    }
    const requested = params.get('gene')
    select(genes.data.some(row => row['Gene'] === requested) ? requested : table.first())
    App.onThemeChange(() => {
        matrix.render()
        redraw()
    })
}

App.initThemeButton()
main().catch(App.fatal)
