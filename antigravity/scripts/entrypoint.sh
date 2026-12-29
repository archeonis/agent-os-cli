#!/bin/bash
set -euo pipefail
umask 077
export HOME=/agy-state XDG_RUNTIME_DIR=/tmp/agy-runtime XDG_DATA_HOME=/agy-state/.local/share AGY_CLI_DISABLE_AUTO_UPDATE=true
mkdir -p "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" /agy-auth/keyrings
if [[ ! -e "$XDG_DATA_HOME/keyrings" && ! -L "$XDG_DATA_HOME/keyrings" ]]; then ln -s /agy-auth/keyrings "$XDG_DATA_HOME/keyrings"; fi
[[ "$(readlink "$XDG_DATA_HOME/keyrings")" == /agy-auth/keyrings ]] || exit 1
chmod 700 "$XDG_RUNTIME_DIR"
# Docker/Podman may run as a host UID with no image passwd entry.
if ! getent passwd "$(id -u)" >/dev/null; then
  cp /etc/passwd /tmp/agy-passwd
  printf 'agent:x:%s:%s:Agent OS:%s:/bin/bash\n' "$(id -u)" "$(id -g)" "$HOME" >> /tmp/agy-passwd
  export NSS_WRAPPER_PASSWD=/tmp/agy-passwd NSS_WRAPPER_GROUP=/etc/group
  export LD_PRELOAD="$(find /usr/lib -name libnss_wrapper.so -print -quit)"
fi
# Use a private D-Bus session and the provider's dedicated GNOME collection.
# Never connect to the host's session bus or keychain.
if [[ ${1:-} != --keyring-session ]]; then
  exec dbus-run-session -- "$0" --keyring-session "$@"
fi
shift
[[ -s /agy-auth/keyring-password ]] || { echo 'Managed Antigravity login is missing.' >&2; exit 1; }
gnome-keyring-daemon --daemonize --unlock --components=secrets </agy-auth/keyring-password >/dev/null
# Verify Secret Service before calling the official CLI.

case "${1:-}" in
  login)
    exec agy login --no-browser
    ;;
  keyring-test)
    printf %s agent-os-probe | secret-tool store --label="Agent OS probe" agent-os probe
    [[ "$(secret-tool lookup agent-os probe)" == agent-os-probe ]]
    secret-tool clear agent-os probe
    ;;
  status)
    exec agy login --status
    ;;
  task)
    shift
    node /opt/agent-os/configure.mjs
    agy login --status >/dev/null || { echo 'Managed Antigravity account needs login.' >&2; exit 1; }
    exec agy "$@"
    ;;
  *) exit 2;;
esac
