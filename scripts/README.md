EpiLib development scripts
================================

`./scripts/rebuild.sh`: Rebuild and validate this checkout's native application.
Quit EpiLib first. The script discovers the checkout and available toolchain.

`./scripts/run.sh [application arguments]`: Launch this checkout's staged app
without rebuilding. On macOS it uses the physical `EpiLib.app` path so the old
`Zotero.app` alias does not supply the Dock name. With no arguments, EpiLib uses
its normal profile and data directories. Explicit `-profile` and `-datadir`
arguments are passed unchanged. No paths to a particular user's directories are
stored in the script.

2xize: Add 2x image rules to CSS files

update-citeproc.sh: Update citeproc.js from Frank Bennett's Bitbucket source

xpi: Build distributable Firefox XPIs from the [Zotero core](https://github.com/zotero/zotero).
