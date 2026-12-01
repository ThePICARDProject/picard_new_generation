# Grid Search & Benchmarking Execution Flow

This document illustrates how [`grid_search.sh`](../grid_search.sh), [`grid_search.py`](../grid_search.py), and [`grid_search.ps1`](../grid_search.ps1) automate hyperparameter grid expansion, validation, execution, metric extraction, and benchmark reporting.

## Workflow Diagram

```mermaid
flowchart TD
    Entry["CLI Entrypoint: grid_search.sh / grid_search.py / grid_search.ps1"]
    Inputs["Load Manifest (--manifest or API /scripts/), Grid JSON (--grid), CLI overrides (-p), or --auto"]
    Validate["Validate types & bounds (min, max, choices) and compute Cartesian product (run_001 .. run_N)"]
    DryCheck{"--dry-run enabled?"}
    DryOut["Print parameter matrix preview table & exit"]

    LoopStart["For each run_i in run_001 .. run_N (start wall-clock timer, save params.json)"]
    ModeCheck{"Execution --mode"}

    ApiFlow["API Mode: Login & CSRF (/auth/session/), submit run, poll /experiments/{id}/, save output.log & result.txt"]
    DirectFlow["Direct Mode: Run spark-submit (or local python for .py / --cmd-template), save output.log & merge part-* to result.txt"]
    DockerFlow["Docker Mode (grid_search.sh): Run docker exec spark-submit, save output.log"]

    Record["Stop timer & append status, duration_sec, params, and artifact paths to state"]
    MoreRuns{"More runs remaining?"}

    Parse["parse_metrics(): Extract accuracy, precision, recall, f1, loss, auc, & custom key-value metrics"]
    Report["Rank by --metric & export benchmark_summary.csv, .json, .md + terminal summary table"]

    Entry --> Inputs --> Validate --> DryCheck
    DryCheck -->|"Yes"| DryOut
    DryCheck -->|"No"| LoopStart
    LoopStart --> ModeCheck
    ModeCheck -->|"api"| ApiFlow
    ModeCheck -->|"direct"| DirectFlow
    ModeCheck -->|"docker"| DockerFlow
    ApiFlow --> Record
    DirectFlow --> Record
    DockerFlow --> Record
    Record --> MoreRuns
    MoreRuns -->|"Yes"| LoopStart
    MoreRuns -->|"No"| Parse --> Report
```

## Key Source Files

- Grid search entrypoints: [`grid_search.sh`](../grid_search.sh), [`grid_search.py`](../grid_search.py), [`grid_search.ps1`](../grid_search.ps1)
- Example manifests & grids: [`codrift.json`](../PICARD2/backend/scripts/manifests/codrift.json), [`supervisedmlrf.json`](../PICARD2/backend/scripts/manifests/supervisedmlrf.json), [`examples/grids/`](../examples/grids/)
- Full CLI reference: [`GRID_SEARCH_GUIDE.md`](../GRID_SEARCH_GUIDE.md)
