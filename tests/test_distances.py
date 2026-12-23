from unittest import TestCase

import numpy as np
import pandas as pd

from mgwas_data_exploration_app.main import jaccard_distances, calculate_linkage_matrix_from_binary


class TestDistances(TestCase):
    def test_jaccard(self):
        a = np.array([[1, 1, -1, 0], [0, 0, 0, 0]])
        b = np.array([[1, -1, -1, 0], [-1, -1, 1, 0], [0, 0, 0, 1]])
        np.testing.assert_allclose(jaccard_distances(a, b), [[1 / 3, 1, 1], [1, 1, 1]])
        np.testing.assert_allclose(np.diag(jaccard_distances(a, a)), 0)

    def test_values_determine_clusters(self):
        # a and c are identical, b is unrelated. No missing values: scipy >= 1.15 considers all traits identical
        traits_df = pd.DataFrame({
            'a': [True, True, True, True, False, False, False, False],
            'b': [True, False, True, False, True, False, True, False],
            'c': [True, True, True, True, False, False, False, False],
            'not a': [False, False, False, False, True, True, True, True],
        })
        summary_df = pd.DataFrame(index=traits_df.columns)
        linkage, _ = calculate_linkage_matrix_from_binary(summary_df, traits_df, symmetric=False)
        self.assertEqual({0, 2}, set(linkage[0, :2]))
        self.assertGreater(linkage[1, 2], 0)
        # symmetric: anti-correlated traits belong together, too
        linkage, _ = calculate_linkage_matrix_from_binary(summary_df, traits_df, symmetric=True)
        np.testing.assert_allclose(linkage[:, 2] > 0, [False, False, True])
        self.assertIn(1, linkage[2, :2])
