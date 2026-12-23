"use strict"
// Run with: node --test tests/
const test = require('node:test')
const assert = require('node:assert/strict')
const PhyloTree = require('../mgwas_data_exploration_app/templates/tree.js')

const {parseNewick, computeLayout, getLeaves, hasLengths} = PhyloTree
const leafNames = (root) => getLeaves(root).map(l => l.name)
const tipNames = (layout) => layout.tips.map(t => t.source.name)

test('parses names, branch lengths, inner labels and comments', () => {
    const root = parseNewick('((A:0.1,B:2e-1)90:0.5[&&NHX:S=x],C:-1)root;')
    assert.deepEqual(leafNames(root), ['A', 'B', 'C'])
    assert.equal(root.name, 'root')
    assert.equal(root.children[0].name, '90')
    assert.equal(root.children[0].length, 0.5)
    assert.equal(root.children[0].children[1].length, 0.2)
    assert.equal(root.children[1].length, -1)
})

test('parses quoted labels', () => {
    assert.deepEqual(leafNames(parseNewick(`('a (b), c:d','it''s',"x;y")`)), ['a (b), c:d', "it's", 'x;y'])
})

test('parses polytomies, single leaves, whitespace and scoary-2 labels', () => {
    assert.deepEqual(leafNames(parseNewick('(A,B,\n C , D);\n')), ['A', 'B', 'C', 'D'])
    assert.deepEqual(leafNames(parseNewick('A;')), ['A'])
    assert.deepEqual(leafNames(parseNewick('(FAM1414-i1-1.1,N0.HOG_1|x);')), ['FAM1414-i1-1.1', 'N0.HOG_1|x'])
})

test('rejects malformed trees', () => {
    for (const bad of ['', ';', '((A,B);', '(A,B));', 'A,B;', "('A,B);", '(A:x,B);', '(A[c,B);']) {
        assert.throws(() => parseNewick(bad), /Invalid Newick/, bad)
    }
})

test('phylogram: depth corresponds to branch lengths', () => {
    const root = parseNewick('((A:1,B:3):1,C:2);')
    assert.equal(hasLengths(root), true)
    const depths = Object.fromEntries(computeLayout(root).tips.map(t => [t.source.name, t.depth]))
    assert.deepEqual(depths, {A: 0.5, B: 1, C: 0.5})
})

test('cladogram: all leaves are aligned, parents are centered', () => {
    const {tips, root} = computeLayout(parseNewick('((A,B),C);'), {useLengths: false})
    assert.deepEqual(tips.map(t => t.depth), [1, 1, 1])
    assert.equal(root.depth, 0)
    assert.equal(root.children[0].pos, 0.5)
    assert.equal(root.pos, 1.25)
})

test('filter prunes the tree and keeps distances', () => {
    const {tips, nodes, root} = computeLayout(parseNewick('(((A:1,B:1):1,C:2):1,D:3);'), {filter: l => 'AD'.includes(l.name)})
    assert.equal(nodes.length, 3)
    assert.deepEqual(tips.map(t => [t.source.name, t.rawDepth]), [['A', 3], ['D', 3]])
    assert.equal(root.size, 2)
    assert.equal(computeLayout(parseNewick('(A,B);'), {filter: () => false}).root, null)
})

test('collapsed clades become tips but remember their leaves', () => {
    const tree = parseNewick('(X,((A,B),C),Y);')
    const {tips, leaves} = computeLayout(tree, {useLengths: false, collapsed: new Set([tree.children[1]])})
    assert.equal(tips.length, 3)
    assert.deepEqual(tips[1].leaves.map(l => l.name), ['A', 'B', 'C'])
    assert.deepEqual(leaves.map(l => l.name), ['X', 'A', 'B', 'C', 'Y'])
})

test('ladderize sorts clades by size', () => {
    assert.deepEqual(tipNames(computeLayout(parseNewick('(((A,B),C),D);'), {ladderize: true})), ['D', 'C', 'A', 'B'])
})

test('slanted cladogram: all branches have the same slope, hence never cross', () => {
    const {nodes} = computeLayout(parseNewick('((A,(B,C)),((D,E),(F,(G,H))),I);'), {useLengths: false, slanted: true})
    for (const n of nodes) {
        // extent on the leaf axis is proportional to the distance to the tips
        assert.ok(Math.abs((1 - n.depth) * 8 - (n.last - n.first)) < 1e-9)
    }
})

test('very deep trees do not exceed the stack', () => {
    const n = 20000
    const newick = '('.repeat(n) + 'x' + Array.from({length: n}, (_, i) => `,l${i})`).join('') + ';'
    const {tips, root} = computeLayout(parseNewick(newick), {useLengths: false})
    assert.equal(tips.length, n + 1)
    assert.equal(root.leaves.length, n + 1)
})

test('branches that cross the visible area are drawn even if their clade is outside', () => {
    const {root} = computeLayout(parseNewick('((A,B),(C,(D,(E,(F,(G,H))))));'), {useLengths: false})
    const [ab, rest] = root.children  // ab: leaves 0-1, connected to the root at position > 1
    assert.ok(root.pos > 1.2)
    assert.equal(PhyloTree.isInRange(ab, 1.1, 1.2), true)
    assert.equal(PhyloTree.isInRange(ab, 6, 7), false)
    assert.equal(PhyloTree.isInRange(rest, 6, 7), true)
})
