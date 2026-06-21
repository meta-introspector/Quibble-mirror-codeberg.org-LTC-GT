# ponytail: minimal Sphinx config. Markdown via myst-parser (no rST rewrite),
# sphinx-rtd-theme for the RTD look, per-language source trees under es/ and fr/.
project = "Quibble"
copyright = "Quibble Team & LibreTech Collective"
html_show_sphinx = False  # drops "Built with Sphinx using a theme provided by Read the Docs."
extensions = ["myst_parser"]

html_theme = "sphinx_rtd_theme"
html_static_path = ["_static"]
html_js_files = ["lang-select.js"]

exclude_patterns = ["_build"]
