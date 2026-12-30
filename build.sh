#!/usr/bin/env bash
#
# Build luci-app-switch into an installable OpenWrt .apk.
#
# Works two ways:
#   1) inside the provided container (Dockerfile), or
#   2) directly on a Debian/Ubuntu host:  sudo ./build.sh
#      (when run as root with apt, it installs its own build prerequisites)
#
# Override via env if you bump firmware or move hardware:
#   OPENWRT_VERSION  (default 25.12.4)
#   TARGET           (default realtek)
#   SUBTARGET        (default rtl930x)
#
set -euo pipefail

OPENWRT_VERSION="${OPENWRT_VERSION:-25.12.4}"
TARGET="${TARGET:-realtek}"
SUBTARGET="${SUBTARGET:-rtl930x}"

PKG_NAME="luci-app-switch"
BASE_URL="https://downloads.openwrt.org/releases/${OPENWRT_VERSION}/targets/${TARGET}/${SUBTARGET}"
OUT="${OUTPUT_DIR:-/output}"
[ -w "$(dirname "${OUT}")" ] 2>/dev/null || OUT="$(pwd)/output"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- locate the package source (container: /src; standalone: next to script) ---
if   [ -d "/src/${PKG_NAME}" ];            then SRC_DIR="/src/${PKG_NAME}"
elif [ -d "${SCRIPT_DIR}/${PKG_NAME}" ];   then SRC_DIR="${SCRIPT_DIR}/${PKG_NAME}"
else
	echo "!!! Cannot find package source '${PKG_NAME}/' (looked in /src and ${SCRIPT_DIR})." >&2
	exit 1
fi

# OpenWrt refuses to build as root unless forced; standalone root runs need this.
FORCE_ROOT=""
[ "$(id -u)" = "0" ] && FORCE_ROOT="FORCE_UNSAFE_CONFIGURE=1 IGNORE_ERRORS= "
export FORCE=1   # we satisfy prereqs ourselves; this only quiets the gate

# --- prerequisites ---
APT_PKGS="build-essential ca-certificates curl file gawk gettext git \
libncurses-dev libssl-dev python3 rsync unzip wget xsltproc zlib1g-dev zstd"

missing=0
command -v rsync >/dev/null 2>&1 || missing=1
command -v file  >/dev/null 2>&1 || missing=1
command -v git   >/dev/null 2>&1 || missing=1
ls /usr/include/ncurses.h /usr/include/ncursesw/ncurses.h >/dev/null 2>&1 || missing=1

if [ "${missing}" = "1" ]; then
	if [ "$(id -u)" = "0" ] && command -v apt-get >/dev/null 2>&1; then
		echo ">>> Installing build prerequisites via apt"
		export DEBIAN_FRONTEND=noninteractive
		apt-get update
		apt-get install -y --no-install-recommends ${APT_PKGS}
	else
		echo "!!! Missing build prerequisites. Install (Debian/Ubuntu):" >&2
		echo "    apt-get install -y ${APT_PKGS}" >&2
		echo "!!! Or run the containerized build instead (see README)." >&2
		exit 1
	fi
fi

WORK="${WORK_DIR:-$(pwd)/work}"
echo ">>> Target: ${OPENWRT_VERSION} ${TARGET}/${SUBTARGET}"
echo ">>> Source: ${SRC_DIR}"
echo ">>> Output: ${OUT}"
mkdir -p "${WORK}" "${OUT}"
cd "${WORK}"

# --- discover + download the SDK (toolchain suffix in the name is variable) ---
echo ">>> Discovering SDK at ${BASE_URL}/"
INDEX="$(curl -fsSL "${BASE_URL}/")"
SDK_FILE="$(printf '%s\n' "${INDEX}" \
	| grep -oE 'openwrt-sdk-[^"<>]*\.tar\.(zst|xz)' | sort -u | head -n1)"
if [ -z "${SDK_FILE}" ]; then
	echo "!!! No SDK found at ${BASE_URL}/ -- check OPENWRT_VERSION/TARGET/SUBTARGET." >&2
	exit 1
fi
echo ">>> SDK: ${SDK_FILE}"
[ -f "${SDK_FILE}" ] || curl -fSL -o "${SDK_FILE}" "${BASE_URL}/${SDK_FILE}"

SDK_DIR="${SDK_FILE%.tar.*}"
if [ ! -d "${SDK_DIR}" ]; then
	echo ">>> Extracting"
	case "${SDK_FILE}" in
		*.tar.zst) tar --use-compress-program=unzstd -xf "${SDK_FILE}" ;;
		*.tar.xz)  tar -xf "${SDK_FILE}" ;;
	esac
fi
cd "${SDK_DIR}"

# --- feeds: update the core feeds so luci-base + luci.mk resolve cleanly ---
echo ">>> Updating feeds (base packages luci)"
./scripts/feeds update base packages luci
./scripts/feeds install luci-base

# --- stage our package and build it ---
echo ">>> Staging package"
rm -rf "package/${PKG_NAME}"
cp -r "${SRC_DIR}" "package/${PKG_NAME}"

echo ">>> Configuring"
make defconfig

echo ">>> Building ${PKG_NAME}"
eval ${FORCE_ROOT} make "package/${PKG_NAME}/compile" V=s

# --- collect the artifact ---
echo ">>> Collecting package"
FOUND="$(find bin -name "${PKG_NAME}*.apk" -print 2>/dev/null | head -n1 || true)"
[ -n "${FOUND}" ] || FOUND="$(find bin -name "${PKG_NAME}*.ipk" -print 2>/dev/null | head -n1 || true)"
if [ -z "${FOUND}" ]; then
	echo "!!! Build produced no package artifact." >&2
	exit 1
fi
cp -v "${FOUND}" "${OUT}/"
echo ">>> Done: ${OUT}/$(basename "${FOUND}")"
