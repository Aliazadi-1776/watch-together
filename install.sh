#!/usr/bin/env bash
# Run from a trusted copy of Watch Together on the target Linux server.
set -euo pipefail
umask 077
cd -P -- "$(dirname -- "$0")"

if [[ $# -ne 0 ]]; then
  echo 'Usage: sudo bash install.sh   (interactive, run again to resume or update)'
  [[ $1 == --help || $1 == -h ]] && exit 0
  exit 2
fi
[[ -t 0 && -t 1 ]] || { echo 'Interactive terminal required. Use ssh -t for remote sessions.' >&2; exit 1; }
[[ -f compose.yaml && -f scripts/install.py ]] || { echo 'Extract the complete project first.' >&2; exit 1; }

have_python() { python3 -I -c 'import sys; sys.exit(sys.version_info < (3, 8))' >/dev/null 2>&1; }
have_compose() {
  local usage
  usage=$(docker compose up --help 2>/dev/null) && [[ $usage == *--wait-timeout* ]]
}
have_builder() { docker buildx version >/dev/null 2>&1; }
have_daemon() { docker info >/dev/null 2>&1; }
have_engine() {
  command -v docker >/dev/null && { command -v dockerd >/dev/null || have_daemon || systemctl cat docker.service >/dev/null 2>&1; }
}
have_tools() { have_python && have_compose && have_builder && have_daemon; }

install_packages() {
  # Only run this part when the corresponding tools are missing.
  . /etc/os-release
  local distro=$ID suite repo file
  local -a packages=()
  case "$distro" in
    debian|ubuntu)
      export DEBIAN_FRONTEND=noninteractive
      apt-get update
      apt-get install -y --no-remove python3 ca-certificates curl
      if ! have_engine || ! have_compose || ! have_builder; then
        repo="https://download.docker.com/linux/$distro"
        if dpkg-query -W -f='${db:Status-Status}' docker.io 2>/dev/null | grep -qx installed; then
          # Never replace the distro engine or remove an existing container runtime.
          if ! have_compose; then
            if [[ "$distro" == debian ]]; then
              packages+=(docker-compose)
            else
              packages+=(docker-compose-v2)
            fi
          fi
          have_builder || packages+=(docker-buildx)
        else
          if ! grep -qsF "$repo" /etc/apt/sources.list /etc/apt/sources.list.d/*.{list,sources}; then
            suite=${UBUNTU_CODENAME:-${VERSION_CODENAME:?}}
            install -d -m 0755 /etc/apt/keyrings
            file=/etc/apt/keyrings/watch-docker.asc
            curl -fsSL --retry 3 "$repo/gpg" -o "$file"
            chmod 0644 "$file"
            printf 'deb [arch=%s signed-by=%s] %s %s stable\n' "$(dpkg --print-architecture)" \
              "$file" "$repo" "$suite" > /etc/apt/sources.list.d/watch-docker.list
            chmod 0644 /etc/apt/sources.list.d/watch-docker.list
            apt-get update
          fi
          have_engine || packages+=(docker-ce docker-ce-cli containerd.io)
          have_compose || packages+=(docker-compose-plugin)
          have_builder || packages+=(docker-buildx-plugin)
        fi
        if (( ${#packages[@]} )); then apt-get install -y --no-remove "${packages[@]}"; fi
      fi
      ;;
    fedora|rhel|centos|rocky|almalinux)
      dnf install -y python3 ca-certificates
      command -v curl >/dev/null || dnf install -y curl
      if ! have_engine || ! have_compose || ! have_builder; then
        case "$distro" in rocky|almalinux) distro=centos ;; esac
        file=/etc/yum.repos.d/docker-ce.repo
        if [[ ! -s $file ]]; then
          curl -fsSL --retry 3 "https://download.docker.com/linux/$distro/docker-ce.repo" -o "$file"
          chmod 0644 "$file"
        fi
        have_engine || packages+=(docker-ce docker-ce-cli containerd.io)
        have_compose || packages+=(docker-compose-plugin)
        have_builder || packages+=(docker-buildx-plugin)
        if (( ${#packages[@]} )); then dnf install -y "${packages[@]}"; fi
      fi
      ;;
    *) echo "Install Python 3.8+, Docker Engine, Buildx and Compose v2 with --wait-timeout on $ID, then rerun." >&2; return 1 ;;
  esac
}

if ! have_tools; then
  if (( EUID != 0 )); then
    command -v sudo >/dev/null || { echo 'Run as root to install missing dependencies or start Docker.' >&2; exit 1; }
    exec sudo bash "$PWD/install.sh"
  fi
  if ! have_python || ! have_compose || ! have_builder || ! have_engine; then
    read -r -p 'نصب پیش‌نیازهای سیستم؟ / Install missing Python, Docker Engine, Compose and Buildx? [Y/n] ' answer
    [[ -z $answer || $answer =~ ^([Yy]|[Yy][Ee][Ss]|بله)$ ]] || exit 1
    install_packages
  fi
  if ! have_daemon; then
    systemctl enable --now docker
    for attempt in {1..20}; do have_daemon && break; sleep 1; done
  fi
  have_tools || { echo 'Check Docker daemon, Buildx, Compose v2 (--wait-timeout) and Python >=3.8.' >&2; exit 1; }
fi
exec python3 -I scripts/install.py
