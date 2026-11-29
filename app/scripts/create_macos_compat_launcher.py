"""Keep historical terminal commands working without giving macOS the old name.

This helper runs during macOS packaging, after EpiLib.app has been assembled.
Only EpiLib.app is distributed. The adjacent Zotero.app directory is a local
compatibility entry point, not another copy of the runtime or a second install.
"""
import argparse
import os
from pathlib import Path
import shutil


# A top-level app symlink is insufficient: macOS can register the path supplied
# to exec as the running bundle URL. This tiny shell entry point first resolves
# the staging directory, then execs the *original native binary* through the
# branded path. No process, shell, or renamed binary remains between the caller
# and EpiLib; arguments, environment, working directory and exit status survive.
LAUNCHER = r'''#!/bin/bash
set -euo pipefail
STAGE_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
EPILIB_EXECUTABLE="$STAGE_DIR/EpiLib.app/Contents/MacOS/zotero"
if [[ ! -x "$EPILIB_EXECUTABLE" ]]; then
    printf '%s\n' 'EpiLib build is missing. Rebuild the app before launching.' >&2
    exit 1
fi
exec "$EPILIB_EXECUTABLE" "$@"
'''


def link_entries(source, destination, excluded=()):
    """Mirror resources with relative links, without duplicating or editing them.

    Existing build tools can still address Zotero.app/Contents/Resources and
    other historical paths. MacOS is handled separately because its zotero
    entry point must be our trampoline, while the rest can remain links.
    """
    for entry in source.iterdir():
        if entry.name not in excluded:
            (destination / entry.name).symlink_to(
                os.path.relpath(entry, destination),
                target_is_directory=entry.is_dir())


def create_launcher(stage):
    """Replace a generated alias/launcher after verifying the real app exists.

    Rebuilds may start with the old top-level symlink or our generated directory.
    Unlink symlinks explicitly: following them during cleanup would delete the
    newly built EpiLib.app. All generated paths stay inside the staging folder;
    this helper never discovers or changes installed apps or user profiles.
    """
    stage = Path(stage).resolve()
    contents = stage / 'EpiLib.app/Contents'
    executable = contents / 'MacOS/zotero'
    if not executable.is_file() or not os.access(executable, os.X_OK):
        raise ValueError(f'EpiLib native executable is missing: {executable}')
    legacy = stage / 'Zotero.app'
    if legacy.is_symlink():
        legacy.unlink()
    elif legacy.exists():
        shutil.rmtree(legacy)

    # Preserve compatibility paths but leave the real bundle and its signing
    # inputs unchanged. The historical command reaches the trampoline first.
    legacy_contents = legacy / 'Contents'
    legacy_macos = legacy_contents / 'MacOS'
    legacy_macos.mkdir(parents=True)
    link_entries(contents, legacy_contents, excluded=('MacOS',))
    link_entries(contents / 'MacOS', legacy_macos, excluded=('zotero',))
    launcher = legacy_macos / 'zotero'
    launcher.write_text(LAUNCHER)
    launcher.chmod(0o755)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', type=Path, help='Staging directory containing EpiLib.app')
    create_launcher(parser.parse_args().stage)
