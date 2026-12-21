# JetBrains PyCharm workflow and headless inspection verification

SightLine was configured, checked, and verified locally with JetBrains PyCharm Community Edition 2025.2.6.5 (`build PC-252.28539.186`, JetBrains Runtime `21.0.9+10-b1038.91 amd64`) without any AI coding plugin or agent assistant. Neither `.junie/` nor `.air/` directories exist in this repository.

## Shared `.idea/` project configuration

All non-personal IDE files are committed under `.idea/` so any engineer or hackathon judge can open the repository directly in PyCharm or IntelliJ IDEA and run every pipeline task in one click:

- `.idea/modules.xml`, `.idea/misc.xml`, `.idea/vcs.xml`, and `.idea/sightline.iml` configure source roots (`sightline/`), test roots (`tests/`), Git integration, and excluded build/data directories (`target/`, `out/`, `web/node_modules/`, `web/dist/`, `.pytest_cache/`).
- `.idea/inspectionProfiles/Project_Default.xml` defines the `SightLine Strict` inspection profile, enabling `PyPep8Inspection`, `PyPep8NamingInspection`, `PyShadowingBuiltinsInspection`, `PyShadowingNamesInspection`, `PyUnusedLocalInspection`, `PyUnreachableCodeInspection`, `PySimplifyBooleanCheckInspection`, `PyRedundantParenthesesInspection`, `PyDefaultArgumentInspection`, `PyBroadExceptionInspection`, and `PyUnnecessaryBackslashInspection`.
- `.idea/runConfigurations/SightLine_Synthetic_Build.xml` runs `python -m sightline demo --out web/public/data/synthetic/tour_pack.json`.
- `.idea/runConfigurations/SightLine_Real_GRID_Audit.xml` runs `python -m sightline analyze --out out/real` with `STL_DATA_DIR=../stl-hackathon-2026-grid-starter`.
- `.idea/runConfigurations/Pytest_Suite.xml` executes the full `tests/` suite with `pytest -q`.
- `.idea/runConfigurations/Web_Console_Dev.xml` starts the Vite development server for the Rust/Wasm tactical console (`npm --prefix web run dev`).

## Reproducible headless inspection audit

SightLine ships an executable wrapper script at `scripts/inspect_jetbrains.sh` that runs PyCharm's `bin/inspect.sh` against the `SightLine Strict` profile over `sightline/`, parses every XML finding report, and fails with a non-zero exit code if any `ERROR` or `WARNING` finding exists.

```bash
JETBRAINS_INSPECT_BIN=/path/to/pycharm-community/bin/inspect.sh \
  ./scripts/inspect_jetbrains.sh /tmp/sightline_jb_inspect
```

### Findings caught and resolved during development

1. Initial headless audit (`PC-252.28539.186`) caught 17 `PyTypeHintsInspection` warnings where PEP 604 `X | None` union annotations broke older interpreter compatibility across `sightline/model.py`, `sightline/ballistics.py`, `sightline/cli.py`, `sightline/models.py`, and `sightline/grid_stream.py`. All 17 annotations were migrated to `typing.Optional` and `typing.Union`.
2. After configuring the local Python SDK, the second inspection pass caught one `PyPep8Inspection` warning (`E203 whitespace before ':'` on slice `samples[idx + 1 :]` at `sightline/ballistics.py:128`).
3. Final verification run after fixing `ballistics.py:128` and adding the pre-filter regex in `grid_stream.py`:

```text
Starting up PyCharm 2025.2.6.5 (build PC-252.28539.186)...done.
Loaded the 'SightLine Strict' profile from the file '.../.idea/inspectionProfiles/Project_Default.xml'
Inspecting with the 'SightLine Strict' profile
Scanning scope...
Analyzing code
Done.
JetBrains headless inspection complete: 0 ERROR/WARNING findings
```
