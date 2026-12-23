"""
Run the app on real datasets.

The datasets are taken from data/<name> or else from data/test_data.tar.xz. Tests are skipped if a dataset is in neither.
The results are written to out/<name> and can be opened in the browser. They link to the templates.
"""
import os
import shutil
import tarfile
import tempfile
from unittest import TestCase, mock

from mgwas_data_exploration_app.main import mgwas_app

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARCHIVE = f'{ROOT}/data/test_data.tar.xz'


class Test(TestCase):
    @classmethod
    def setUpClass(cls):
        tempdir = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tempdir.cleanup)
        cls.extracted = tempdir.name
        with tarfile.open(ARCHIVE) as archive:
            archive.extractall(cls.extracted, filter='data')

    def run_test(self, name: str, **kwargs):
        src = next((d for d in (f'{ROOT}/data/{name}', f'{self.extracted}/{name}') if os.path.isdir(d)), None)
        if src is None:
            self.skipTest(f'dataset {name} is not available')
        dst = f'{ROOT}/out/{name}'
        if os.path.isdir(dst):
            shutil.rmtree(dst)
        shutil.copytree(src, dst, ignore_dangling_symlinks=True)
        with mock.patch.dict(os.environ, MGWAS_LINK_ONLY='true'):
            mgwas_app(
                summary_df=f'{dst}/summary_orig.tsv',
                traits_df=f'{dst}/traits_df.tsv',
                app_config=f'{dst}/app_config.json',
                workdir=dst,
                **kwargs
            )
        for file in ('overview.html', 'overview_plot.svg', 'overview_tree.json', 'summary.tsv', 'app/tree.js'):
            self.assertTrue(os.path.isfile(f'{dst}/{file}'), file)

    def test_tetr(self):
        self.run_test('tetr', is_numeric=False)

    def test_44prop_small(self):
        self.run_test('44prop-small', is_numeric=False, dendrogram_x_scale='squareroot')

    def test_44prop_small_numeric(self):
        self.run_test('44prop-small-numeric', is_numeric=True)

    def test_44prop_small_numeric_only(self):
        self.run_test('44prop-small-numeric-only', is_numeric=True)

    def test_44prop_full(self):
        self.run_test('44prop-full', is_numeric=False, dendrogram_x_scale='squareroot')

    def test_44prop_full_numeric(self):
        self.run_test('44prop-full-numeric', is_numeric=True)
