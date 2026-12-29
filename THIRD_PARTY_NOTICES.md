# Third-party notices

FlowC bundles or uses the following third-party components. Their licenses
remain with their respective authors.

| Component | Used for | License |
| --- | --- | --- |
| [tree-sitter](https://github.com/tree-sitter/tree-sitter) / `web-tree-sitter` | WASM parsing runtime | MIT |
| [tree-sitter-c](https://github.com/tree-sitter/tree-sitter-c) | C grammar (WASM via `tree-sitter-wasms`) | MIT |
| [tree-sitter-cpp](https://github.com/tree-sitter/tree-sitter-cpp) | C++ grammar (WASM via `tree-sitter-wasms`) | MIT |
| [tree-sitter-wasms](https://github.com/Gregoor/tree-sitter-wasms) | Prebuilt grammar `.wasm` files | Unlicense |
| [CodeMirror 6](https://codemirror.net/) (`codemirror`, `@codemirror/*`, `@lezer/*`) | Code editor, C/C++ highlighting, lint UI | MIT |
| [esbuild](https://esbuild.github.io/) | Front-end bundling (build-time only) | MIT |

The C and C++ grammars were originally generated from their grammar
repositories and are redistributed here in WebAssembly form. The full license
texts are shipped inside the corresponding npm packages under `node_modules/`.
