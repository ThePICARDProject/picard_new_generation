# Regular PICARD Experiment Execution Flow

This document illustrates how a single experiment is created, queued, executed, and monitored in PICARD through the React frontend, Django API, Celery/Redis worker queue, and Apache Spark cluster.

## Workflow Diagram

```mermaid
flowchart TD
    subgraph Client ["React Frontend (Browser)"]
        U1["User logs in (/auth/user_login/ or GitHub OAuth)"]
        U2["Upload CSV dataset & script + JSON manifest (optional)"]
        U3["Submit.jsx: Select dataset, script & single set of args via ArgumentConfiguration modal"]
        U4["Experiments.jsx: Click Run / Re-run"]
        U5["Poll GET /experiments/{id}/ every 4s for status & live output"]
        U6["Manually inspect logs or download GET /experiments/{id}/result/"]
    end

    subgraph Django ["Django Backend + MySQL"]
        D1["POST /experiments/create/ (validate_algorithm_arguments -> Pending)"]
        D2["POST /experiments/{id}/run/ (lock User, check active duplicate, set Queued)"]
    end

    subgraph Queue ["Redis + Celery Worker"]
        C1["run_db_script(experiment_id): set status = Running, clear stale artifacts"]
        C2["build_spark_command(): build spark-submit + protocol args"]
        C3["Merge part-* files from SHARED_DIR into experiment.result, set Success/Failed"]
    end

    subgraph Spark ["Spark Cluster (spark-master & spark-worker)"]
        S1["Execute spark-submit job and write part-* output files"]
    end

    U1 --> U2 --> U3
    U3 --> D1
    D1 --> U4
    U4 --> D2
    D2 -->|"Enqueue via Redis"| C1
    C1 --> C2
    C2 -->|"subprocess.Popen"| S1
    S1 -->|"Stream stdout/stderr & part-* files"| C3
    U4 --> U5
    C3 -.->|"Status & output read from DB/media"| U5
    U5 -->|"Status is Success"| U6
```

## Key Source Files

- Frontend submission & polling: [`Submit.jsx`](../PICARD2/frontend/src/pages/Submit.jsx), [`ArgumentConfiguration.jsx`](../PICARD2/frontend/src/components/experiments/ArgumentConfiguration.jsx), [`WorkspaceProvider.jsx`](../PICARD2/frontend/src/components/workspace/WorkspaceProvider.jsx), [`Experiments.jsx`](../PICARD2/frontend/src/pages/Experiments.jsx)
- Backend API & validation: [`experiments/views.py`](../PICARD2/backend/experiments/views.py), [`experiments/urls.py`](../PICARD2/backend/experiments/urls.py), [`scripts/algorithms.py`](../PICARD2/backend/scripts/algorithms.py)
- Worker & Spark command builder: [`experiments/tasks.py`](../PICARD2/backend/experiments/tasks.py), [`experiments/commands.py`](../PICARD2/backend/experiments/commands.py)
