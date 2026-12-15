# legacy/ — retired Python generators (specification reference)

`make-repo.py` and `landing.py` at the repository root are **not used by the
build**. They are kept as the behavioural specification the Node implementation
was ported from, and are read-only references:

- `make-repo.py` — package discovery, `.eop` builds, index layout, Release
  signing, directory pages, the CLI/environment contract.
- `landing.py` — the portal landing page and directory-listing markup/CSS
  whose visual style the Vue components reproduce.

The build now runs entirely through `src/cli.js` (core engine in
`src/core/`, Nuxt render layer in `src/site/`). See `README.md` for usage.

Both files are left in place rather than copied here so existing scripts that
reference their paths keep working; this directory only documents their role.