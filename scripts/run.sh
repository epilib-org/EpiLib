#!/usr/bin/env bash
# Launch this checkout's staged EpiLib app without rebuilding or choosing a
# different library. Every argument is passed unchanged to the application.
set -euo pipefail

# Resolve the checkout physically, including any symlinked parent directories.
# On macOS, executing through the legacy Zotero.app alias can make the running
# Dock item use that alias's name despite correctly branded bundle metadata.
# CDPATH is cleared so shell navigation settings cannot contaminate the path.
# The subshell leaves the caller's working directory intact for relative args.
ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"

# Keep the executable's compatibility name. The actual macOS bundle must be
# EpiLib.app; never fall back to the legacy alias or an installed Zotero copy.
# Linux staging names follow the existing build system and have no Dock alias.
case "$(uname -s)" in
	Darwin)
		executable_dir="$ROOT_DIR/app/staging/EpiLib.app/Contents/MacOS"
		;;
	Linux)
		case "$(uname -m)" in
			x86_64) arch=x86_64 ;;
			arm64|aarch64) arch=arm64 ;;
			*) printf '%s\n' 'Unsupported Linux architecture.' >&2; exit 1 ;;
		esac
		executable_dir="$ROOT_DIR/app/staging/Zotero_linux-$arch"
		;;
	*) printf '%s\n' 'Unsupported host: this launcher supports macOS and Linux.' >&2; exit 1 ;;
esac

# Fail before launch with an actionable message. Resolve the executable's
# directory too in case staging itself is reached through a directory symlink.
if [[ ! -x "$executable_dir/zotero" ]]; then
	printf '%s\n' 'EpiLib build is missing. Run ./scripts/rebuild.sh, then try again.' >&2
	exit 1
fi
executable_dir="$(CDPATH= cd -- "$executable_dir" && pwd -P)"

# Isolate the development instance by default, but honor an explicit caller
# choice. No profile or data directory is injected: EpiLib uses its normal
# defaults unless the caller supplies -profile/-datadir. exec forwards signals
# and the application's eventual exit status without an extra shell process.
export MOZ_NO_REMOTE="${MOZ_NO_REMOTE-1}"
exec "$executable_dir/zotero" "$@"
