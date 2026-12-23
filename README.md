# mGWAS data exploration app

> [!NOTE]
> This tool was built for [Scoary2](https://github.com/MrTomRod/scoary-2)!

## Description

This is a simple, static HTML/JS data exploration that allows you to explore the results of mGWAS software, particularly large phenotypic datasets.

## Output

The app produces two HTML pages:

- `overview.html`: All traits in the dataset: dendrogram, scores and metadata. Search, filter and sort traits; click on a
  branch of the dendrogram to select a cluster.
- `trait.html`: A more detailed view of a single trait: phylogenetic tree, associated genes, coverage matrix and
  distribution of the values.

The pages load data, which browsers do not allow for files opened directly from disk. To view them locally, start a web
server in the output folder and open <http://localhost:8000/overview.html>:

```shell
python3 -m http.server
```

There are no external dependencies: the pages work offline and will keep working.

The usage of this app is described on the Scoary2 [wiki](https://github.com/MrTomRod/scoary-2/wiki/App).

## Installation

1) Using pip: `pip install mgwas-data-exploration-app`
2) Using docker: `docker pull troder/scoary-2`

## How to prepare your data

### Expected folder structure

The app expects the following folder structure:

```
.
└── workdir
    ├── summary.tsv
    ├── traits.tsv
    ├── tree.nwk
    ├── isolate_info.tsv (optional)
    └── traits
        ├── trait1
        │   ├── coverage-matrix.tsv
        │   ├── meta.json
        │   ├── result.tsv
        │   └── values.tsv
        ├── trait2
        │   └── ...
        └── ...
```

### Input arguments

- `summary_df`: A table with the results of the mGWAS analysis. Rows: traits; columns: scores (e.g. `best_fisher_q`) and metadata. (Separator: tab)
- `traits_df`: A table with the values of the traits (binary or numeric). Rows: isolates; columns: traits. (Separator: tab)
- `workdir`: Folder where the mGWAS output must be located, exepect to find a folder 'traits' with subfolders for each trait.
- `is_numeric`: Whether the data is numeric or binary.
- `app_config`: A JSON file that overwrites the default app config. See the default [config.json](mgwas_data_exploration_app/templates/config.json). (Optional)
- `symmetric`: Whether correlated and anti-correlated traits should cluster together. (Default: True)
- `distance_metric`: The distance metric for the clustering of binary data. See the [scipy documentation](https://docs.scipy.org/doc/scipy/reference/generated/scipy.spatial.distance.cdist.html).
  (Binary data only; default: jaccard)
- `linkage_method`: The linkage method for the clustering. One of [single, complete, average, weighted, ward, centroid, median]. (Default: ward)
- `optimal_ordering`: Whether to use optimal ordering. See [scipy.cluster.hierarchy.linkage](https://docs.scipy.org/doc/scipy/reference/generated/scipy.cluster.hierarchy.linkage.html) (Default: True)
- `corr_scale`: Whether to scale numeric data before clustering. (Numeric data only; default: True)
- `corr_method`: The correlation method for numeric data. One of [pearson, kendall, spearman]. (Numeric data only; default: pearson)
- `dendrogram_x_scale`: The x-axis scale for the dendrogram. One of [linear, squareroot, log, symlog, logit]. (Default: linear)
- `scores_x_scale`: The x-axis scale for the scores plot. One of [linear, manhattan]. (Default: manhattan)

### Usage

Get help with `mgwas-data-exploration-app --help` or reading the docstring of [main.py](mgwas_data_exploration_app/main.py).

**Python**

<details>

  <summary>Click here to expand.</summary>

```python
from mgwas_data_exploration_app.main import mgwas_app

mgwas_app(
    summary_df="summary.tsv",  # or a pandas.DataFrame
    traits_df="traits.tsv",  # or a pandas.DataFrame
    workdir="out",
    is_numeric=False,
    app_config="app_config.json",  # or dict (optional)
    symmetric=True,
    distance_metric="jaccard",
    linkage_method="ward",
    optimal_ordering=True,
    corr_scale=True,
    corr_method="pearson",
    dendrogram_x_scale="linear",
    scores_x_scale="manhattan",
)
```

</details>

**Command line**

<details>

  <summary>Click here to expand.</summary>

```shell
mgwas-data-exploration-app \
    --summary_df summary.tsv \
    --traits_df traits.tsv \
    --workdir out \
    --is_numeric False \
    --symmetric True \
    --distance_metric jaccard \
    --linkage_method ward \
    --optimal_ordering True \
    --corr_scale True \
    --corr_method pearson \
    --dendrogram_x_scale linear \
    --scores_x_scale manhattan
```

</details>

## Development

The frontend is plain HTML, CSS and JavaScript without a build step, see [templates](mgwas_data_exploration_app/templates):

- `tree.js`: Phylogenetic tree engine. Parses Newick, draws on canvas, exports SVG and PNG. Layouts (`tree-config.type` in
  `config.json`): Hierarchical, Rectangular, Diagonal, Circular, Radial. Independent of the rest of the app.
- `common.js`, `common.css`: Shared helpers and styles.
- `overview.*`, `trait.*`: The two pages.

`overview.html` reads the dendrogram from `overview_tree.json`. `overview_plot.svg` contains the same plot for use in
publications.

Run the tests:

```shell
python -m unittest
node --test tests/test_tree.js
```
