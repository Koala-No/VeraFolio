# Use a five-tier declarative visualizer contract and sandbox-traced code diagrams instead of raw HTML or freehand LLM pointer drawings

Interactive explanations need manipulable diagrams (sliders, geometric constructions, charts, and step-by-step linked-list or tree visualizations), yet injecting raw LLM-generated HTML into the host DOM exposes local storage and credentials, while asking an LLM to draw pointer transitions freehand frequently produces wrong `next`, `prev`, or `parent` edges on circular queues, AVL rotations, and B+ tree splits. We therefore separate conceptual visuals from code-state diagrams behind two deterministic contracts:

1. Conceptual **InteractiveWidget** blocks use a five-tier declarative registry with strict pre-render validators: theme-aware `SVG` (requiring `viewBox`, `<title>`, and `<desc>`), `Mermaid` / `Mindmap`, strict-JSON `Chart.js`, `GeoGebra` coordinate command lists with explicit bounds, and null-origin `<iframe sandbox="allow-scripts">` `Interactive HTML` documents (requiring learner controls, a `reset` button, accessible labels, and host communication limited to `postMessage` resize and follow-up prompt events).
2. Data-structure and algorithm **ExecutionTraceDiagram** blocks execute bounded C, C++, or Python snippets inside `VerificationSandbox` (`--network=none`) to capture real step-by-step stack, array, and heap-pointer snapshots, which the client renders as an interactive stepper with optional stylus pointer-prediction overlays.

## Considered Options

- **Render LLM HTML/JS directly inside the React host tree**: Breaks origin isolation in Tauri desktop/mobile webviews and lets malformed scripts corrupt workbench state.
- **Generate data-structure diagrams solely via LLM Mermaid/SVG text**: Hallucinates pointer state after multi-step mutations and cannot guarantee fidelity to actual code execution.

## Consequences

- Imported or AI-generated visual payloads remain purely declarative data validated before reaching the canvas; rejected payloads surface actionable repair diagnostics without crashing the study view.
- Standalone **ExecutionTraceDiagram** computes up to 128 snapshots for restricted Python and C/C++ syntax. Local C/C++ preview interprets a parsed program on bounded integer, array and node storage. Only this simulator updates automatically as the learner edits. Full C/C++ compilation and verified questions require the connected Docker sandbox. Each server run requires confirmation for the displayed destination, source and integer input.
- Desktop learners may select a trusted CPython 3.10+ interpreter through a native system dialog. Its path and file digest stay in device storage. The native command passes a fixed teaching interpreter to Python with isolated startup flags and reads source as JSON data on stdin. It walks an integer-only AST with 128 steps, 64 array entries and a three-second deadline. Imported source cannot select a binary. These traces never grant mastery credit.
- The separate offline Python mode runs MicroPython in a fresh, disposable Web Worker. The app ships the pinned WebAssembly binary and [its license](../../web/public/micropython-license.txt). The host supplies bounded stdout and Emscripten exception plumbing. Filesystem, network, JavaScript proxy and memory growth calls are unavailable. The worker returns output or an error. The UI terminates it at three seconds and caps output at 16 KiB. The interpreter heap is 512 KiB within the binary's initial linear memory. Check the ABI and the offline browser test on package upgrades.
