import json
import os
import tempfile
from unittest import TestCase

import numpy as np
import pandas as pd
from scipy.cluster import hierarchy

from mgwas_data_exploration_app.main import mgwas_app, APP_FILES
from mgwas_data_exploration_app.plotting import linkage_to_newick


class TestDendrogram(TestCase):
    def test_newick(self):
        linkage = np.array([[0, 1, 1., 2], [2, 3, 3., 3]])
        # top to bottom: the reverse of what scipy returns
        self.assertEqual("(('b':1,'a':1):2,'it''s':3);", linkage_to_newick(linkage, ['a', 'b', "it's"]))

    def test_same_order_as_plot(self):
        rng = np.random.default_rng(0)
        labels = [f't{i}' for i in range(60)]
        linkage = hierarchy.linkage(rng.random((60, 5)), method='ward', optimal_ordering=True)
        newick = linkage_to_newick(linkage, labels)
        plotted = hierarchy.dendrogram(linkage, labels=labels, no_plot=True)['ivl']
        self.assertEqual(newick.split("'")[1::2], plotted[::-1])

    def test_deep_tree(self):
        n = 5000  # exceeds the recursion limit
        linkage = np.array([[0, 1, 1., 2]] + [[n + i, i + 2, i + 2., i + 3] for i in range(n - 2)])
        self.assertEqual(linkage_to_newick(linkage, list(range(n))).count("'"), 2 * n)

    def test_app(self):
        rng = np.random.default_rng(0)
        traits = [f'trait {i}' for i in range(10)]
        summary_df = pd.DataFrame({'best_fisher_q': rng.random(10)}, index=traits)
        traits_df = pd.DataFrame(rng.random((20, 10)) > 0.5, columns=traits)
        with tempfile.TemporaryDirectory() as workdir:
            os.mkdir(f'{workdir}/traits')
            mgwas_app(summary_df=summary_df, traits_df=traits_df, workdir=workdir, is_numeric=False, app_config={})
            for file in ['overview.html', 'trait.html', 'overview_plot.svg', 'app/config.json', *(f'app/{f}' for f in APP_FILES)]:
                self.assertTrue(os.path.isfile(f'{workdir}/{file}'), file)
            with open(f'{workdir}/overview_tree.json') as f:
                tree = json.load(f)
            summary = pd.read_csv(f'{workdir}/summary.tsv', sep='\t', index_col=0)
            self.assertEqual(tree['newick'].split("'")[1::2], list(summary.index)[::-1])
            self.assertEqual(tree['scores_x_scale'], 'manhattan')
