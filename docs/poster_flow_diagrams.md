# Poster-Ready Experiment Workflow Diagrams

Simplified, square-proportioned Mermaid diagrams designed for project posters comparing PICARD's current manual Web UI workflow against the new automated Grid Search & Benchmarking workflow.

> **Poster Export Tip:** To get crisp, print-ready vector graphics, copy any `mermaid` block below into [mermaid.live](https://mermaid.live) and export as **SVG** (best for posters at any scale) or high-DPI **PNG**.

---

## Option A: Square Unified Comparison (Shared Backend)

Highlights how the Grid Search CLI bypasses the React frontend (or the entire web stack in Direct mode) for rapid testing and experimentation while keeping a compact square aspect ratio.

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#ffffff"
    primaryColor: "#dbeafe"
    primaryBorderColor: "#2563eb"
    primaryTextColor: "#0f172a"
    lineColor: "#334155"
    edgeLabelBackground: "#ffffff"
---
flowchart TD
    U["User (Browser)"] --> FE["React Frontend (1 run)"]
    Dev["Researcher + Manifest"] --> GS["Grid Search CLI (N combos)"]

    FE --> API["Django API & Celery"]
    GS -->|"API Mode (Bypasses UI)"| API
    GS -->|"Direct Mode (No Web Stack)"| Spark["Spark / Local Runner"]
    API --> Spark

    Spark -->|"Web UI Flow"| R1["Manual 1-Run Inspection"]
    Spark -->|"Grid Search Flow"| R2["Benchmark Report (CSV / JSON / MD)"]

    classDef newFlow fill:#bfdbfe,stroke:#1d4ed8,stroke-width:2px,color:#0f172a;
    class Dev,GS,R2 newFlow;
```

---

## Option B: Square Two-Column Comparison (No Crossing Arrows)

Places both workflows side-by-side in a balanced 2-column × 4-row grid for maximum poster readability.

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#ffffff"
    primaryColor: "#dbeafe"
    primaryBorderColor: "#2563eb"
    primaryTextColor: "#0f172a"
    lineColor: "#334155"
    edgeLabelBackground: "#ffffff"
---
flowchart TD
    subgraph Current ["Current Flow: Manual Web UI"]
        direction TB
        C1["User -> React Frontend"] --> C2["Django API & Celery"]
        C2 --> C3["Spark Cluster (1 run)"]
        C3 --> C4["Manual Result Check"]
    end

    subgraph New ["New Flow: Grid Search CLI"]
        direction TB
        N1["CLI + Manifest & Grid"] --> N2["Bypass UI -> API or Spark"]
        N2 --> N3["Run All N Combos & Time"]
        N3 --> N4["Ranked Table (CSV/JSON/MD)"]
    end

    classDef newFlow fill:#bfdbfe,stroke:#1d4ed8,stroke-width:2px,color:#0f172a;
    class N1,N2,N3,N4 newFlow;
```
