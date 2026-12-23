"use strict"

/**
 * tree.js: a small, dependency-free phylogenetic tree engine.
 *
 *   const tree = new PhyloTree(container, {newick: '((A:1,B:2):1,C:3);', layout: 'Hierarchical'})
 *   tree.setData({
 *       leafStyles: {A: {shape: 'hexagon', fillColour: '#000'}},
 *       tracks: [{label: 'gene', values: {A: {colour: '#000', label: 'present'}}}]
 *   })
 *
 * Layouts (names are compatible with Phylocanvas, so existing config.json files keep working):
 *   Rectangular   root left, leaves right
 *   Hierarchical  root on top, leaves at the bottom
 *   Diagonal      like Rectangular, but with slanted branches
 *   Circular      root in the center, leaves on a circle
 *   Radial        unrooted, equal-angle
 *
 * Three stages, each usable on its own:
 *   PhyloTree.parseNewick(text)           text  -> tree of {name, length, children, parent}
 *   PhyloTree.computeLayout(root, opts)   tree  -> {nodes, tips} with abstract coordinates:
 *                                         pos = leaf axis (0, 1, 2, ...), depth = root-to-tip axis (0..1)
 *   new PhyloTree(...)                    draws a layout via a Painter (canvas, or SVG for export)
 *
 * No function here is recursive: trees may be arbitrarily deep.
 */
const PhyloTree = (() => {
    const LAYOUTS = ['Hierarchical', 'Rectangular', 'Diagonal', 'Circular', 'Radial']
    const TAU = 2 * Math.PI
    const CIRCLE_START = -Math.PI / 2 + 0.12  // start at 12 o'clock, leave a gap for the track titles
    const CIRCLE_SPAN = TAU - 0.24
    const FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", monospace'

    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))


    // ---------------------------------------------------------------- parsing

    /**
     * Parse a Newick string. Supports quoted labels, comments, branch lengths and polytomies.
     *
     * @returns {{name: string, length: ?number, children: [], parent: ?Object}} root node
     */
    const parseNewick = (text) => {
        const makeNode = (parent) => ({name: '', length: null, children: [], parent})
        const fail = (msg, i) => {
            throw new Error(`Invalid Newick tree: ${msg} (at character ${i + 1})`)
        }

        const root = makeNode(null)
        let node = root
        let depth = 0
        let done = false
        let hasContent = false
        let i = 0

        while (i < text.length && !done) {
            const c = text[i]
            if (/\s/.test(c)) {
                i++
            } else if (c === '[') {  // comment
                const end = text.indexOf(']', i)
                if (end === -1) fail('unclosed comment', i)
                i = end + 1
            } else if (c === '(') {
                if (node.children.length || node.name) fail('unexpected "("', i)
                const child = makeNode(node)
                node.children.push(child)
                node = child
                depth++
                hasContent = true
                i++
            } else if (c === ',') {
                if (!node.parent) fail('unexpected ","', i)
                const sibling = makeNode(node.parent)
                node.parent.children.push(sibling)
                node = sibling
                i++
            } else if (c === ')') {
                if (!node.parent) fail('unbalanced ")"', i)
                node = node.parent
                depth--
                i++
            } else if (c === ':') {
                const match = /^:\s*([^\s,()\[\];]+)/.exec(text.slice(i, i + 64))
                const length = match ? Number(match[1]) : NaN
                if (Number.isNaN(length)) fail('invalid branch length', i)
                node.length = length
                i += match[0].length
            } else if (c === ';') {
                done = true
            } else if (c === "'" || c === '"') {  // quoted label; a doubled quote is an escaped quote
                let label = ''
                let j = i + 1
                while (true) {
                    if (j >= text.length) fail('unclosed quote', i)
                    if (text[j] === c) {
                        if (text[j + 1] !== c) break
                        j++
                    }
                    label += text[j++]
                }
                node.name = label
                hasContent = true
                i = j + 1
            } else {
                let j = i
                while (j < text.length && !/[\s,():;\[\]]/.test(text[j])) j++
                // unquoted labels may contain blanks in the wild: join the pieces
                node.name += (node.name ? ' ' : '') + text.slice(i, j)
                hasContent = true
                i = j
            }
        }
        if (depth !== 0) fail('unbalanced "("', text.length - 1)
        if (!hasContent) fail('empty', 0)
        return root
    }

    /** List all nodes, parents before children, siblings in order. */
    const preorder = (root) => {
        const out = []
        const stack = [root]
        while (stack.length) {
            const node = stack.pop()
            out.push(node)
            for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
        }
        return out
    }

    const getLeaves = (root) => preorder(root).filter(n => !n.children.length)

    const hasLengths = (root) => preorder(root).some(n => n.parent && n.length)


    // ----------------------------------------------------------------- layout

    /**
     * Calculate abstract coordinates.
     *
     * @param {Object} root Output of parseNewick
     * @param {boolean} useLengths Use branch lengths; otherwise draw a cladogram with aligned leaves
     * @param {boolean} ladderize Sort clades by size
     * @param {Set} collapsed Internal nodes to be drawn as a single tip
     * @param {?function(Object): boolean} filter Decides which leaves are kept. The rest of the tree is pruned.
     * @param {?function(number): number} heightScale Rescales the distance to the tips (0..1 -> 0..1)
     * @param {boolean} slanted Place nodes such that straight lines between them do not cross (in cladograms)
     * @returns {{nodes: [], tips: [], leaves: [], root: ?Object}} display nodes: {source, children, parent, pos, depth, first,
     *   last, leaves, maxDepth, collapsed}. first/last: extent on the leaf axis
     */
    const computeLayout = (root, {
        useLengths = true, ladderize = false, collapsed = new Set(), filter = null, heightScale = null,
        slanted = false
    } = {}) => {
        // 1) Make display nodes bottom-up; drop filtered leaves and the single-child nodes this creates
        const display = new Map()
        const all = preorder(root)
        for (let i = all.length - 1; i >= 0; i--) {
            const source = all[i]
            const length = source.length ?? 0
            if (!source.children.length) {
                if (filter && !filter(source)) continue
                display.set(source, {source, children: [], length, size: 1, height: 0, reach: 0})
                continue
            }
            const children = source.children.map(c => display.get(c)).filter(Boolean)
            source.children.forEach(c => display.delete(c))
            if (!children.length) continue
            if (children.length === 1) {
                children[0].length += length
                display.set(source, children[0])
                continue
            }
            if (ladderize) children.sort((a, b) => a.size - b.size)
            const node = {
                source, children, length,
                size: children.reduce((sum, c) => sum + c.size, 0),  // number of leaves
                height: slanted  // in edges; slanted: in leaves, so that all branches have the same slope
                    ? children.reduce((sum, c) => sum + c.size, 0) - 1
                    : 1 + Math.max(...children.map(c => c.height)),
                reach: Math.max(...children.map(c => c.length + c.reach)),  // in branch lengths
            }
            children.forEach(c => c.parent = node)
            display.set(source, node)
        }
        const top = display.get(root)
        if (!top) return {nodes: [], tips: [], leaves: [], root: null}
        top.parent = null

        // 2) Depth, top-down
        const total = useLengths ? top.reach : top.height
        const scale = (depth) => {
            const relative = total ? depth / total : 1
            return heightScale ? 1 - heightScale(clamp(1 - relative, 0, 1)) : relative
        }
        const nodes = []
        const tips = []
        const leaves = []  // of the whole tree, in display order. The leaves of any node are a slice of this array
        const stack = [top]
        while (stack.length) {
            const node = stack.pop()
            node.leafStart = leaves.length
            Object.defineProperty(node, 'leaves', {get: () => leaves.slice(node.leafStart, node.leafStart + node.size)})
            nodes.push(node)
            node.rawDepth = useLengths
                ? (node.parent ? node.parent.rawDepth + node.length : 0)
                : total - node.height
            node.depth = scale(node.rawDepth)
            node.maxDepth = scale(node.rawDepth + (useLengths ? node.reach : node.height))
            node.collapsed = node.children.length > 0 && collapsed.has(node.source)
            if (node.collapsed) {
                const inner = [...node.children].reverse()
                while (inner.length) {
                    const {source, children} = inner.pop()
                    if (!children.length) leaves.push(source)
                    for (let i = children.length - 1; i >= 0; i--) inner.push(children[i])
                }
                node.children = []
            } else if (!node.children.length) {
                leaves.push(node.source)
            }
            if (node.children.length) {
                for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
            } else {
                node.pos = node.first = node.last = tips.length
                tips.push(node)
            }
        }

        // 3) Leaf axis, bottom-up
        for (let i = nodes.length - 1; i >= 0; i--) {
            const {children} = nodes[i]
            if (!children.length) continue
            const lastChild = children[children.length - 1]
            nodes[i].first = children[0].first
            nodes[i].last = lastChild.last
            nodes[i].pos = slanted
                ? (nodes[i].first + nodes[i].last) / 2
                : (children[0].pos + lastChild.pos) / 2
        }
        return {nodes, tips, leaves, root: top}
    }

    /**
     * Is any part of this clade, or of the branch that connects it to its parent, between two leaf axis positions?
     * The branch matters: it may cross the visible area even if the whole clade is far outside.
     */
    const isInRange = (node, lo, hi) => {
        const parentPos = node.parent ? node.parent.pos : node.pos
        return Math.max(node.last, parentPos) >= lo && Math.min(node.first, parentPos) <= hi
    }

    /** Equal-angle layout: every clade gets a wedge proportional to its number of tips. Sets node.ux/uy/angle. */
    const computeRadial = ({nodes, tips}, useLengths) => {
        const step = TAU / Math.max(1, tips.length)
        for (const node of nodes) {
            node.angle = (((node.first + node.last) / 2) + 0.5) * step - Math.PI / 2
            if (!node.parent) {
                node.ux = node.uy = 0
                continue
            }
            const length = useLengths ? Math.max(0, node.length) : 1
            node.ux = node.parent.ux + Math.cos(node.angle) * length
            node.uy = node.parent.uy + Math.sin(node.angle) * length
        }
    }


    // --------------------------------------------------------------- painters

    /** Vertices of leaf symbols on a unit circle. Unknown shapes are drawn as circles. */
    const polygon = (n, rotation = 0) => Array.from({length: n}, (_, i) =>
        [Math.sin(rotation + i * TAU / n), -Math.cos(rotation + i * TAU / n)])
    const SHAPES = {
        square: polygon(4, Math.PI / 4),
        diamond: polygon(4),
        triangle: polygon(3),
        pentagon: polygon(5),
        hexagon: polygon(6),
        octagon: polygon(8, Math.PI / 8),
        star: polygon(10).map(([x, y], i) => i % 2 ? [x * 0.45, y * 0.45] : [x, y]),
        cross: [[-1, -.35], [-.35, -.35], [-.35, -1], [.35, -1], [.35, -.35], [1, -.35],
            [1, .35], [.35, .35], [.35, 1], [-.35, 1], [-.35, .35], [-1, .35]],
    }

    class CanvasPainter {
        constructor(ctx) {
            this.ctx = ctx
        }

        _finish({fill, stroke, width = 1, dash}) {
            const {ctx} = this
            if (fill) {
                ctx.fillStyle = fill
                ctx.fill()
            }
            if (stroke) {
                ctx.strokeStyle = stroke
                ctx.lineWidth = width
                ctx.lineCap = ctx.lineJoin = 'round'
                ctx.setLineDash(dash || [])
                ctx.stroke()
            }
        }

        /** Many polylines, one style: [[x, y, x, y, ...], ...] */
        lines(polylines, style) {
            const {ctx} = this
            ctx.beginPath()
            for (const p of polylines) {
                ctx.moveTo(p[0], p[1])
                for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1])
            }
            this._finish(style)
        }

        polygon(points, style) {
            const {ctx} = this
            ctx.beginPath()
            points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))
            ctx.closePath()
            this._finish(style)
        }

        circle(x, y, r, style) {
            this.ctx.beginPath()
            this.ctx.arc(x, y, r, 0, TAU)
            this._finish(style)
        }

        arc(x, y, r, start, end, style) {
            this.ctx.beginPath()
            this.ctx.arc(x, y, r, start, end)
            this._finish(style)
        }

        sector(x, y, r0, r1, start, end, style) {
            this.ctx.beginPath()
            this.ctx.arc(x, y, r1, start, end)
            this.ctx.arc(x, y, r0, end, start, true)
            this.ctx.closePath()
            this._finish(style)
        }

        text(text, x, y, {size, fill, angle = 0, align = 'left', bold = false}) {
            const {ctx} = this
            ctx.save()
            ctx.translate(x, y)
            ctx.rotate(angle)
            ctx.font = `${bold ? '600 ' : ''}${size}px ${FONT}`
            ctx.fillStyle = fill
            ctx.textAlign = align
            ctx.textBaseline = 'middle'
            ctx.fillText(text, 0, 0)
            ctx.restore()
        }

        clip(x, y, w, h, draw) {
            this.ctx.save()
            this.ctx.beginPath()
            this.ctx.rect(x, y, w, h)
            this.ctx.clip()
            draw()
            this.ctx.restore()
        }
    }

    const escapeXml = (s) => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]))
    const num = (x) => String(Math.round(x * 100) / 100)

    /** Same interface as CanvasPainter, but writes SVG. */
    class SvgPainter {
        constructor(width, height, background) {
            this.width = width
            this.height = height
            this.clips = 0
            this.out = background ? [`<rect width="${width}" height="${height}" fill="${escapeXml(background)}"/>`] : []
        }

        _style({fill, stroke, width = 1, dash}) {
            let s = `fill="${fill ? escapeXml(fill) : 'none'}"`
            if (stroke) {
                s += ` stroke="${escapeXml(stroke)}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"`
                if (dash) s += ` stroke-dasharray="${dash.join(' ')}"`
            }
            return s
        }

        _path(d, style) {
            this.out.push(`<path d="${d}" ${this._style(style)}/>`)
        }

        lines(polylines, style) {
            if (!polylines.length) return
            this._path(polylines.map(p => {
                let d = `M${num(p[0])} ${num(p[1])}`
                for (let i = 2; i < p.length; i += 2) d += `L${num(p[i])} ${num(p[i + 1])}`
                return d
            }).join(''), style)
        }

        polygon(points, style) {
            this._path('M' + points.map(([x, y]) => `${num(x)} ${num(y)}`).join('L') + 'Z', style)
        }

        circle(x, y, r, style) {
            this.out.push(`<circle cx="${num(x)}" cy="${num(y)}" r="${num(r)}" ${this._style(style)}/>`)
        }

        _arcTo(x, y, r, start, end) {
            const large = Math.abs(end - start) > Math.PI ? 1 : 0
            return `A${num(r)} ${num(r)} 0 ${large} ${end > start ? 1 : 0} ${num(x + r * Math.cos(end))} ${num(y + r * Math.sin(end))}`
        }

        arc(x, y, r, start, end, style) {
            this._path(`M${num(x + r * Math.cos(start))} ${num(y + r * Math.sin(start))}` + this._arcTo(x, y, r, start, end), style)
        }

        sector(x, y, r0, r1, start, end, style) {
            this._path(`M${num(x + r1 * Math.cos(start))} ${num(y + r1 * Math.sin(start))}` + this._arcTo(x, y, r1, start, end)
                + `L${num(x + r0 * Math.cos(end))} ${num(y + r0 * Math.sin(end))}` + this._arcTo(x, y, r0, end, start) + 'Z', style)
        }

        text(text, x, y, {size, fill, angle = 0, align = 'left', bold = false}) {
            const anchor = {left: 'start', center: 'middle', right: 'end'}[align]
            this.out.push(`<text transform="translate(${num(x)} ${num(y)}) rotate(${num(angle * 360 / TAU)})" dy="0.35em" `
                + `font-size="${num(size)}" ${bold ? 'font-weight="600" ' : ''}text-anchor="${anchor}" fill="${escapeXml(fill)}">${escapeXml(text)}</text>`)
        }

        clip(x, y, w, h, draw) {
            const id = `clip${this.clips++}`
            this.out.push(`<clipPath id="${id}"><rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}"/></clipPath><g clip-path="url(#${id})">`)
            draw()
            this.out.push('</g>')
        }

        toString() {
            return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.width}" height="${this.height}" `
                + `viewBox="0 0 ${this.width} ${this.height}" font-family="${escapeXml(FONT)}">\n${this.out.join('\n')}\n</svg>\n`
        }
    }


    // ----------------------------------------------------------------- engine

    const DEFAULTS = {
        newick: null,
        layout: 'Hierarchical',
        width: null,  // default: width of container
        height: 400,
        useLengths: true,
        ladderize: false,
        showLabels: true,
        interactive: true,  // tooltips, zoom, pan, collapse
        filter: null,
        heightScale: null,
        rowHeight: null,  // fixed distance between leaves (linear layouts only): use together with setOffset()
        padding: 12,
        nodeSize: 5,
        trackSize: 16,
        trackGap: 3,
        label: (leaf) => leaf.name,
        theme: () => ({ink: '#1b2027', muted: '#6b7480', faint: '#c9ced6', accent: '#0f766e', background: '#ffffff'}),
        onHover: null,  // ({leaf | clade, tracks, x, y} | null) => void
        onClickLeaf: null,  // (name) => void
    }

    class PhyloTree {
        constructor(container, options = {}) {
            this.options = {...DEFAULTS, ...options}
            if (!LAYOUTS.includes(this.options.layout)) this.options.layout = DEFAULTS.layout
            this.source = parseNewick(this.options.newick)
            this.hasLengths = hasLengths(this.source)
            this.collapsed = new Set()
            this.leafStyles = {}
            this.tracks = []
            this.highlighted = new Set()  // leaf names
            this.hovered = null  // display node
            this.view = {k: 1, x: 0, y: 0}  // linear layouts only use k and x (= offset on the leaf axis)

            this.container = container
            this.canvas = document.createElement('canvas')
            this.canvas.style.display = 'block'
            this.canvas.setAttribute('role', 'img')
            this.canvas.setAttribute('aria-label', 'Phylogenetic tree')
            container.append(this.canvas)
            this.ctx = this.canvas.getContext('2d')

            this._computeLayout()
            this.resize()
            if (this.options.interactive) this._addInteraction()
        }

        // --------------------------------------------------------- public API

        /** Names of the leaves in display order. Collapsed clades are included. */
        get leafNames() {
            return this.display.leaves.map(l => l.name)
        }

        get isLinear() {
            return !['Circular', 'Radial'].includes(this.options.layout)
        }

        /**
         * @param {Object} leafStyles {leafName: {shape, fillColour}}
         * @param {[]} tracks [{label, values: {leafName: {colour, label}}}]
         */
        setData({leafStyles, tracks}) {
            if (leafStyles) this.leafStyles = leafStyles
            if (tracks) this.tracks = tracks
            this.draw()
        }

        setOptions(options) {
            Object.assign(this.options, options)
            this.hovered = null
            this._computeLayout()
            if ('layout' in options) this.view = {k: 1, x: 0, y: 0}
            this.resize()
        }

        /** Highlight the path from the root to these leaves. */
        highlight(names) {
            const next = new Set(names)
            if (next.size === this.highlighted.size && [...next].every(n => this.highlighted.has(n))) return
            this.highlighted = next
            this.draw()
        }

        /** Highlight a clade (display node, see hitTest). */
        hover(node) {
            if (node === this.hovered) return
            this.hovered = node
            this.draw()
        }

        toggleCollapse(node) {
            if (this.collapsed.has(node.source)) this.collapsed.delete(node.source)
            else this.collapsed.add(node.source)
            this.setOptions({})
        }

        expandAll() {
            this.collapsed.clear()
            this.setOptions({})
        }

        /** Reset zoom. */
        fit() {
            this.view = {k: 1, x: 0, y: 0}
            this.draw()
        }

        /** Zoom around a point on the canvas (default: center). */
        zoomBy(factor, px = this.width / 2, py = this.height / 2) {
            const {view} = this
            const k = clamp(view.k * factor, 1, this.isLinear ? Math.max(1, this.display.tips.length / 4) : 40)
            const f = k / view.k
            if (this.isLinear) {
                const {start} = this.geometry
                const p = (this._vertical ? py : px) - start
                view.x = p - (p - view.x) * f
            } else {
                const {cx, cy} = this.geometry
                view.x = (px - cx) - (px - cx - view.x) * f
                view.y = (py - cy) - (py - cy - view.y) * f
            }
            view.k = k
            this.draw()
        }

        /** Scroll position in pixels. Only used in combination with options.rowHeight. */
        setOffset(offset) {
            this.view.x = -offset
            this.draw()
        }

        resize(width = this.options.width ?? this.container.clientWidth, height = this.options.height) {
            this.width = Math.max(50, width)
            this.height = height
            this.draw()
        }

        /** Draw at the next animation frame; repeated calls are merged. */
        draw() {
            if (this._frame) return
            this._frame = requestAnimationFrame(() => {
                this._frame = null
                this.drawNow()
            })
        }

        drawNow() {
            const ratio = window.devicePixelRatio || 1
            const [w, h] = [Math.round(this.width * ratio), Math.round(this.height * ratio)]
            if (this.canvas.width !== w || this.canvas.height !== h) {
                this.canvas.width = w
                this.canvas.height = h
                this.canvas.style.width = `${this.width}px`
                this.canvas.style.height = `${this.height}px`
            }
            this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
            this.ctx.clearRect(0, 0, this.width, this.height)
            this._render(new CanvasPainter(this.ctx))
        }

        /** The current view as SVG document. */
        toSVG() {
            const painter = new SvgPainter(this.width, this.height, this.options.theme().background)
            this._render(painter)
            return painter.toString()
        }

        /** The current view as PNG. Returns Promise<Blob>. */
        toPNG(scale = 3) {
            const canvas = document.createElement('canvas')
            canvas.width = this.width * scale
            canvas.height = this.height * scale
            const ctx = canvas.getContext('2d')
            ctx.scale(scale, scale)
            ctx.fillStyle = this.options.theme().background
            ctx.fillRect(0, 0, this.width, this.height)
            this._render(new CanvasPainter(ctx))
            return new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
        }

        /** Display node at a canvas position: an internal node, a tip, or null. */
        hitTest(x, y) {
            const {geometry, display} = this
            if (!geometry || !display.root) return null

            let best = null
            let bestDistance = 9
            for (const node of display.nodes) {
                if (node.px === undefined) continue
                const distance = Math.hypot(node.px - x, node.py - y)
                if (distance < bestDistance) {
                    best = node
                    bestDistance = distance
                }
            }
            if (best) return best

            const {tips} = display
            if (this.isLinear) {
                const [along, across] = this._vertical ? [y, x] : [x, y]
                // tips: anywhere on the marker, metadata or label
                const tip = tips[Math.floor((along - geometry.start - this.view.x) / geometry.spacing)]
                const inside = along >= geometry.start && along <= geometry.end
                if (tip && inside && across > geometry.depthToPx(tip.depth) - 6) return tip
                // otherwise: the bar that connects the children of a node
                return display.nodes.find(n => n.children.length && n.px !== undefined
                    && Math.abs(geometry.depthToPx(n.depth) - across) < 4
                    && along > geometry.posToPx(n.children[0].pos)
                    && along < geometry.posToPx(n.children[n.children.length - 1].pos)) ?? null
            }
            if (this.options.layout === 'Circular') {
                const dx = x - geometry.x0, dy = y - geometry.y0
                if (Math.hypot(dx, dy) < geometry.radius - 6) return null
                const angle = ((Math.atan2(dy, dx) - CIRCLE_START) % TAU + TAU) % TAU
                return tips[Math.floor(angle / CIRCLE_SPAN * tips.length)] ?? null
            }
            // Radial: on the ray of a tip
            return tips.find(tip => {
                const dx = x - tip.px, dy = y - tip.py
                const along = dx * Math.cos(tip.angle) + dy * Math.sin(tip.angle)
                const across = Math.abs(dy * Math.cos(tip.angle) - dx * Math.sin(tip.angle))
                return across < 6 && along > 0 && along < geometry.tail
            }) ?? null
        }

        // ---------------------------------------------------------- internals

        /** Do leaves run from top to bottom? */
        get _vertical() {
            return this.options.layout !== 'Hierarchical'
        }

        get _useLengths() {
            return this.options.useLengths && this.hasLengths
        }

        _computeLayout() {
            const {ladderize, filter, heightScale} = this.options
            this.display = computeLayout(this.source, {
                useLengths: this._useLengths, ladderize, filter, heightScale, collapsed: this.collapsed,
                slanted: this.options.layout === 'Diagonal'
            })
            if (this.options.layout === 'Radial') computeRadial(this.display, this._useLengths)
            const lengths = this.display.tips.map(t => this._tipLabel(t).length)
            this.maxLabelLength = lengths.reduce((a, b) => Math.max(a, b), 0)
        }

        _tipLabel(tip) {
            if (!tip.collapsed) return this.options.label(tip.source)
            return `${tip.source.name ? tip.source.name + ' ' : ''}(${tip.size} leaves)`
        }

        _render(painter) {
            const theme = this.options.theme()
            for (const node of this.display.nodes) node.px = node.py = undefined
            if (!this.display.root) return
            if (this.isLinear) this._renderLinear(painter, theme)
            else this._renderPolar(painter, theme)
        }

        /** Space for metadata tracks and labels, and font size. */
        _measure(spacing, available) {
            const {tracks, options} = this
            const fontSize = Math.min(12, spacing * 0.9)
            const charWidth = fontSize * 0.61
            const showLabels = options.showLabels && fontSize >= 5
            const maxChars = Math.floor(Math.max(0, available * 0.4) / charWidth)
            const chars = Math.min(this.maxLabelLength, maxChars)
            return {
                fontSize, showLabels, chars,
                tracksSize: tracks.length ? tracks.length * (options.trackSize + options.trackGap) + 6 : 0,
                labelSize: showLabels ? chars * charWidth + 6 : 0,
            }
        }

        _truncate(label, chars) {
            return label.length > chars ? label.slice(0, Math.max(1, chars - 1)) + '…' : label
        }

        /** Sort branches into normal and highlighted ones. */
        _isAccent(node) {
            for (let n = node; this.hovered && n; n = n.parent) if (n === this.hovered) return true
            return false
        }

        _highlightedNodes() {
            const out = new Set()
            if (!this.highlighted.size) return out
            for (const tip of this.display.tips) {
                if (!tip.leaves.some(l => this.highlighted.has(l.name))) continue
                for (let n = tip; n && !out.has(n); n = n.parent) out.add(n)
            }
            return out
        }

        /** Colors of a tip in a track, as [{colour, fraction}]. Collapsed clades may have several. */
        _trackColors(track, tip) {
            const counts = new Map()
            let total = 0
            for (const leaf of tip.leaves) {
                const value = track.values[leaf.name]
                if (!value) continue
                counts.set(value.colour, (counts.get(value.colour) || 0) + 1)
                total++
            }
            return [...counts].map(([colour, n]) => ({colour, fraction: n / total}))
        }

        _drawMarker(painter, tip, size, theme) {
            const style = this.leafStyles[tip.source.name]
            if (!style || tip.collapsed || size < 1.5) return
            const vertices = SHAPES[style.shape]
            const look = {fill: style.fillColour, stroke: theme.muted, width: 0.75}
            if (vertices) painter.polygon(vertices.map(([x, y]) => [tip.px + x * size, tip.py + y * size]), look)
            else painter.circle(tip.px, tip.py, size, look)
        }

        _drawHoveredNode(painter, theme) {
            const node = this.hovered
            if (node && node.px !== undefined && (node.children.length || node.collapsed)) {
                painter.circle(node.px, node.py, 4.5, {fill: theme.accent, stroke: theme.background, width: 1.5})
            }
        }

        _renderLinear(painter, theme) {
            const {options, display, view, tracks} = this
            const {tips, nodes} = display
            const vertical = this._vertical
            const slanted = options.layout === 'Diagonal'
            const pad = options.padding
            const fixed = options.rowHeight !== null

            // along: leaf axis; across: root-to-tip axis
            const [alongSize, acrossSize] = vertical ? [this.height, this.width] : [this.width, this.height]
            const XY = vertical ? (along, across) => [across, along] : (along, across) => [along, across]

            // room for track titles: before the first leaf
            const titleSize = tracks.length ? Math.max(...tracks.map(t => t.label.length)) * 6.8 + 8 : 0
            const start = fixed ? 0 : pad + titleSize
            const end = fixed ? alongSize : alongSize - pad
            const base = (end - start) / tips.length
            if (!fixed) {
                view.x = clamp(view.x, (end - start) * (1 - view.k), 0)
            }
            const spacing = fixed ? options.rowHeight : base * view.k
            const m = this._measure(spacing, acrossSize)
            const nodeSize = Math.min(options.nodeSize, spacing * 0.42)
            const treeStart = pad
            const treeEnd = Math.max(treeStart + 20, acrossSize - pad - nodeSize - 2 - m.tracksSize - m.labelSize)
            const posToPx = (pos) => start + view.x + (pos + 0.5) * spacing
            const depthToPx = (depth) => treeStart + depth * (treeEnd - treeStart)
            this.geometry = {start, end, spacing, posToPx, depthToPx}

            // visible interval on the leaf axis: skip everything else
            const lo = (start - view.x - start) / spacing - 1
            const hi = (end - view.x - start) / spacing + 1
            const visibleTips = tips.slice(Math.max(0, Math.floor(lo)), Math.ceil(hi))
            const highlighted = this._highlightedNodes()

            const normal = [], accent = [], leaders = []
            const triangles = []
            for (const node of nodes) {
                if (!isInRange(node, lo, hi)) continue
                const along = posToPx(node.pos), across = depthToPx(node.depth);
                [node.px, node.py] = XY(along, across)
                const parentAcross = node.parent ? depthToPx(node.parent.depth) : across - 6
                const branch = !node.parent
                    ? [...XY(along, parentAcross), node.px, node.py]
                    : slanted
                        ? [...XY(posToPx(node.parent.pos), parentAcross), node.px, node.py]
                        : [...XY(posToPx(node.parent.pos), parentAcross), ...XY(along, parentAcross), node.px, node.py]
                normal.push(branch)
                if (highlighted.has(node) || this._isAccent(node)) accent.push(branch)
                if (node.collapsed) {
                    const tipAcross = depthToPx(node.maxDepth), half = Math.min(8, spacing * 0.42)
                    triangles.push([[node.px, node.py], XY(along - half, tipAcross), XY(along + half, tipAcross)])
                }
            }
            for (const tip of visibleTips) {
                const across = depthToPx(tip.collapsed ? tip.maxDepth : tip.depth) + nodeSize + 2
                if ((m.showLabels || tracks.length) && treeEnd - across > 4) {
                    const along = posToPx(tip.pos)
                    leaders.push([...XY(along, across), ...XY(along, treeEnd + nodeSize)])
                }
            }

            const clip = vertical ? [0, start, this.width, end - start] : [start, 0, end - start, this.height]
            painter.clip(...clip, () => {
                painter.lines(leaders, {stroke: theme.faint, width: 1, dash: [1, 3]})
                painter.lines(normal, {stroke: theme.ink, width: 1.25})
                for (const t of triangles) painter.polygon(t, {fill: theme.faint, stroke: theme.ink, width: 1})
                if (accent.length) painter.lines(accent, {stroke: theme.accent, width: 2.25})
                for (const tip of visibleTips) this._drawMarker(painter, tip, nodeSize, theme)
                this._drawHoveredNode(painter, theme)

                // metadata
                const cell = spacing - Math.min(3, spacing * 0.15)
                tracks.forEach((track, i) => {
                    const t0 = treeEnd + nodeSize + 6 + i * (options.trackSize + options.trackGap)
                    const t1 = t0 + options.trackSize
                    for (const tip of visibleTips) {
                        let along = posToPx(tip.pos) - cell / 2
                        for (const {colour, fraction} of this._trackColors(track, tip)) {
                            const next = along + cell * fraction
                            painter.polygon([XY(along, t0), XY(next, t0), XY(next, t1), XY(along, t1)], {fill: colour})
                            along = next
                        }
                    }
                })

                // labels
                if (!m.showLabels) return
                const across = treeEnd + nodeSize + 4 + m.tracksSize
                for (const tip of visibleTips) {
                    const [x, y] = XY(posToPx(tip.pos), across)
                    const accented = highlighted.has(tip) || this._isAccent(tip)
                    painter.text(this._truncate(this._tipLabel(tip), m.chars), x, y, {
                        size: m.fontSize, angle: vertical ? 0 : Math.PI / 2,
                        fill: accented ? theme.accent : theme.ink, bold: accented,
                    })
                }
            })

            // track titles
            tracks.forEach((track, i) => {
                const across = treeEnd + nodeSize + 6 + i * (options.trackSize + options.trackGap) + options.trackSize / 2
                const [x, y] = XY(start - 6, across)
                painter.text(track.label, x, y, {
                    size: 11, fill: theme.muted, align: vertical ? 'left' : 'right', angle: vertical ? -Math.PI / 2 : 0
                })
            })
        }

        _renderPolar(painter, theme) {
            const {options, display, view, tracks} = this
            const {tips, nodes} = display
            const circular = options.layout === 'Circular'
            const cx = this.width / 2, cy = this.height / 2
            const outer = Math.min(cx, cy) - options.padding

            // font size and radius depend on each other: start with the largest possible radius
            const step = (circular ? CIRCLE_SPAN : TAU) / tips.length
            let m = this._measure(outer * view.k * step * 0.6, outer)
            m = this._measure((outer - m.tracksSize - m.labelSize) * view.k * step, outer)
            const tail = m.tracksSize + m.labelSize + options.nodeSize + 6
            const base = Math.max(20, outer - tail)
            const x0 = cx + view.x, y0 = cy + view.y
            const radius = base * view.k
            this.geometry = {cx, cy, x0, y0, radius, tail}

            const highlighted = this._highlightedNodes()
            const normal = [], accent = [], arcs = []
            const polar = (r, a) => [x0 + r * Math.cos(a), y0 + r * Math.sin(a)]

            if (circular) {
                for (const node of nodes) {
                    node.angle = CIRCLE_START + (node.pos + 0.5) * step;
                    [node.px, node.py] = polar(node.depth * radius, node.angle)
                    const isAccent = highlighted.has(node) || this._isAccent(node)
                    if (!node.parent) continue
                    const r = node.parent.depth * radius
                    const line = [...polar(r, node.angle), node.px, node.py];
                    (isAccent ? accent : normal).push(line)
                    const [a, b] = [node.parent.angle, node.angle].sort((p, q) => p - q)
                    if (r > 0 && b > a) arcs.push({r, a, b, isAccent})
                }
            } else {
                // fit the bounding box
                let [minX, maxX, minY, maxY] = [0, 0, 0, 0]
                for (const {ux, uy} of nodes) {
                    minX = Math.min(minX, ux); maxX = Math.max(maxX, ux)
                    minY = Math.min(minY, uy); maxY = Math.max(maxY, uy)
                }
                const room = (size) => Math.max(40, size - 2 * (options.padding + tail))
                const scale = view.k * Math.min(room(this.width) / (maxX - minX || 1), room(this.height) / (maxY - minY || 1))
                for (const node of nodes) {
                    node.px = x0 + (node.ux - (minX + maxX) / 2) * scale
                    node.py = y0 + (node.uy - (minY + maxY) / 2) * scale
                    if (!node.parent) continue
                    const line = [node.parent.px, node.parent.py, node.px, node.py];
                    (highlighted.has(node) || this._isAccent(node) ? accent : normal).push(line)
                }
            }

            painter.lines(normal, {stroke: theme.ink, width: 1.25})
            for (const {r, a, b, isAccent} of arcs) if (!isAccent) painter.arc(x0, y0, r, a, b, {stroke: theme.ink, width: 1.25})
            for (const {r, a, b, isAccent} of arcs) if (isAccent) painter.arc(x0, y0, r, a, b, {stroke: theme.accent, width: 2.25})
            if (accent.length) painter.lines(accent, {stroke: theme.accent, width: 2.25})

            const spacing = circular ? radius * step : 14
            const nodeSize = Math.min(options.nodeSize, spacing * 0.42)

            if (circular) {
                painter.lines(
                    tips.filter(t => radius - t.depth * radius > 6)
                        .map(t => [...polar(t.depth * radius + nodeSize + 2, t.angle), ...polar(radius + nodeSize, t.angle)]),
                    {stroke: theme.faint, width: 1, dash: [1, 3]}
                )
            }

            for (const tip of tips) {
                const accented = highlighted.has(tip) || this._isAccent(tip)
                const cos = Math.cos(tip.angle), sin = Math.sin(tip.angle)
                // position at a distance from the start of the metadata, in viewing direction of the tip
                const at = circular
                    ? (d) => polar(radius + d, tip.angle)
                    : (d) => [tip.px + cos * d, tip.py + sin * d]

                if (tip.collapsed) {
                    const reach = circular ? Math.max(8, (tip.maxDepth - tip.depth) * radius) : 12
                    const half = circular ? Math.min(8, spacing * 0.42) : 5
                    const [ex, ey] = [tip.px + cos * reach, tip.py + sin * reach]
                    painter.polygon([[tip.px, tip.py], [ex - sin * half, ey + cos * half], [ex + sin * half, ey - cos * half]],
                        {fill: theme.faint, stroke: theme.ink, width: 1})
                }
                this._drawMarker(painter, tip, nodeSize, theme)

                const gap = tip.collapsed && !circular ? 16 : nodeSize + 4
                tracks.forEach((track, i) => {
                    const d0 = gap + i * (options.trackSize + options.trackGap), d1 = d0 + options.trackSize
                    if (circular) {
                        const cell = step * 0.9
                        let a = tip.angle - cell / 2
                        for (const {colour, fraction} of this._trackColors(track, tip)) {
                            painter.sector(x0, y0, radius + d0, radius + d1, a, a + cell * fraction, {fill: colour})
                            a += cell * fraction
                        }
                    } else {
                        const h = Math.min(5, m.fontSize / 2)
                        let d = d0
                        for (const {colour, fraction} of this._trackColors(track, tip)) {
                            const next = d + (d1 - d0) * fraction
                            const [[ax, ay], [bx, by]] = [at(d), at(next)]
                            painter.polygon([[ax - sin * h, ay + cos * h], [bx - sin * h, by + cos * h],
                                [bx + sin * h, by - cos * h], [ax + sin * h, ay - cos * h]], {fill: colour})
                            d = next
                        }
                    }
                })

                if (m.showLabels) {
                    const [x, y] = at(gap + m.tracksSize)
                    const flip = cos < 0
                    painter.text(this._truncate(this._tipLabel(tip), m.chars), x, y, {
                        size: m.fontSize, angle: flip ? tip.angle + Math.PI : tip.angle, align: flip ? 'right' : 'left',
                        fill: accented ? theme.accent : theme.ink, bold: accented,
                    })
                }
            }
            this._drawHoveredNode(painter, theme)

            if (circular) {
                tracks.forEach((track, i) => {
                    const r = radius + nodeSize + 4 + i * (options.trackSize + options.trackGap) + options.trackSize / 2
                    painter.text(track.label, x0, y0 - r, {size: 10, fill: theme.muted, align: 'center'})
                })
            }
        }

        _addInteraction() {
            const {canvas} = this
            const position = (event) => {
                const box = canvas.getBoundingClientRect()
                return [event.clientX - box.left, event.clientY - box.top]
            }
            let drag = null

            canvas.addEventListener('pointerdown', (event) => {
                if (event.button !== 0) return
                drag = {x: event.clientX, y: event.clientY, view: {...this.view}, moved: false}
            })
            canvas.addEventListener('pointermove', (event) => {
                if (drag) {
                    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
                    if (!drag.moved && Math.hypot(dx, dy) > 4) {
                        drag.moved = true
                        canvas.setPointerCapture(event.pointerId)
                        this.hover(null)
                        this.options.onHover?.(null)
                    }
                    if (drag.moved) {
                        canvas.style.cursor = 'grabbing'
                        this.view.x = drag.view.x + (this.isLinear && this._vertical ? dy : dx)
                        this.view.y = drag.view.y + dy
                        this.draw()
                    }
                    return
                }
                const [x, y] = position(event)
                const node = this.hitTest(x, y)
                this.hover(node)
                const clickable = node && (node.children.length || node.collapsed || this.options.onClickLeaf)
                canvas.style.cursor = clickable ? 'pointer' : 'default'
                if (!this.options.onHover) return
                const isLeaf = node && !node.children.length && !node.collapsed
                this.options.onHover(node && {
                    leaf: isLeaf ? node.source.name : null,
                    clade: isLeaf ? null : {
                        name: node.source.name, leaves: node.leaves.map(l => l.name), collapsed: node.collapsed
                    },
                    tracks: isLeaf
                        ? this.tracks.map(t => ({label: t.label, ...t.values[node.source.name]})).filter(t => t.colour)
                        : [],
                    x: event.clientX, y: event.clientY,
                })
            })
            canvas.addEventListener('pointerup', (event) => {
                const wasDrag = drag?.moved
                const wasDown = Boolean(drag)
                drag = null
                canvas.style.cursor = 'default'
                if (wasDrag || !wasDown) return
                const node = this.hitTest(...position(event))
                if (!node) return
                if (node.children.length || node.collapsed) {
                    this.options.onHover?.(null)
                    this.toggleCollapse(node)
                } else {
                    this.options.onClickLeaf?.(node.source.name)
                }
            })
            canvas.addEventListener('pointercancel', () => drag = null)
            canvas.addEventListener('pointerleave', () => {
                if (drag) return
                this.hover(null)
                this.options.onHover?.(null)
            })
            // plain scrolling must scroll the page: zoom only with ctrl / cmd (also sent by trackpad pinches)
            canvas.addEventListener('wheel', (event) => {
                if (!event.ctrlKey && !event.metaKey) return
                event.preventDefault()
                this.zoomBy(Math.exp(-clamp(event.deltaY, -100, 100) * 0.005), ...position(event))
            }, {passive: false})
        }
    }

    Object.assign(PhyloTree, {LAYOUTS, SHAPES, parseNewick, computeLayout, isInRange, preorder, getLeaves, hasLengths, SvgPainter})
    return PhyloTree
})()

if (typeof module !== 'undefined') module.exports = PhyloTree
