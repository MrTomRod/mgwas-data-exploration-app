import os
import tempfile
from unittest import TestCase, mock

import numpy as np
import pandas as pd

from mgwas_data_exploration_app.main import mgwas_app, copy_app, calculate_linkage_matrix_from_numeric
from mgwas_data_exploration_app.plotting import replace_zeros

TRAITS = [f't{i}' for i in range(8)]


def run_app(summary_df, traits_df, **kwargs):
    with tempfile.TemporaryDirectory() as workdir:
        os.mkdir(f'{workdir}/traits')
        mgwas_app(summary_df=summary_df, traits_df=traits_df, workdir=workdir, **kwargs)
        return pd.read_csv(f'{workdir}/summary.tsv', sep='\t', index_col=0)


class TestEdgeCases(TestCase):
    def setUp(self):
        rng = np.random.default_rng(0)
        self.summary = pd.DataFrame(rng.random((8, 3)), index=TRAITS, columns=['best_fisher_q', 'best_empirical_p', 'best_fq*ep'])
        self.values = pd.DataFrame(rng.random((20, 8)), columns=TRAITS)

    def test_zero_scores(self):
        self.summary.loc['t0', ['best_fisher_q', 'best_fq*ep']] = 0
        summary = run_app(self.summary, self.values > 0.5, is_numeric=False)
        self.assertEqual(0, summary.at['t0', 'best_fisher_q'])  # only the plot is adjusted

    def test_replace_zeros(self):
        nan = float('nan')
        for values, expected in [
            ([0, 1, nan], [1e-16, 1, nan]),
            ([0, 1e-40, 1], [1e-41, 1e-40, 1]),
            ([0, 0, nan], [1e-16, 1e-16, nan]),
            ([0.5, 1, nan], [0.5, 1, nan]),
        ]:
            result = replace_zeros(pd.DataFrame({'a': values}))['a']
            np.testing.assert_allclose(result, expected)
        self.assertGreater(replace_zeros(pd.DataFrame({'a': [0, 5e-324]})).min().min(), 0)

    def test_constant_numeric_trait(self):
        self.values['t3'] = 1.5
        for kwargs in ({}, {'corr_scale': False}, {'corr_method': 'spearman'}, {'symmetric': False}):
            with self.subTest(**kwargs):
                self.assertEqual(set(TRAITS), set(run_app(self.summary, self.values, is_numeric=True, **kwargs).index))

    def test_constant_trait_does_not_affect_others(self):
        others = [t for t in TRAITS if t != 't3']
        before, _ = calculate_linkage_matrix_from_numeric(self.summary.loc[others], self.values)
        self.values['t3'] = 1.5
        after, _ = calculate_linkage_matrix_from_numeric(self.summary, self.values)
        # the closest pair is still the same, at the same distance
        self.assertAlmostEqual(before[0, 2], after[0, 2])

    def test_app_config_is_optional_and_not_modified(self):
        run_app(self.summary, self.values > 0.5, is_numeric=False, app_config=None)
        config = {}
        run_app(self.summary, self.values > 0.5, is_numeric=False, app_config=config)
        self.assertEqual({}, config)

    def test_link_only(self):
        for value, is_link in [('true', True), ('True', True), ('1', True), ('false', False), ('', False)]:
            with self.subTest(value=value), tempfile.TemporaryDirectory() as workdir:
                with mock.patch.dict(os.environ, MGWAS_LINK_ONLY=value):
                    copy_app(workdir, {})
                self.assertEqual(is_link, os.path.islink(f'{workdir}/trait.html'))
