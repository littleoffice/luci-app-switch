# Builds luci-app-switch into an OpenWrt .apk, written to ./output:
#
#   docker build -o output .        (or: podman build -o output .)
#
# The package is architecture-independent, so the .apk works on any 25.12.x
# device whatever SDK builds it. To use another SDK image, pick a tag from
# https://hub.docker.com/r/openwrt/sdk/tags and pass its parts:
#   --build-arg OPENWRT_VERSION=25.12.5 --build-arg TARGET=x86-64

ARG OPENWRT_VERSION=25.12.7
ARG TARGET=realtek-rtl930x_nand

FROM docker.io/openwrt/sdk:${TARGET}-${OPENWRT_VERSION} AS build

COPY --chown=buildbot:buildbot luci-app-switch package/luci-app-switch

# Keep this one RUN, and the result outside /builder: the base image declares
# /builder a VOLUME, and Podman discards what a RUN writes there when it ends.
RUN ./scripts/feeds update base packages luci \
	&& ./scripts/feeds install luci-base \
	&& make defconfig \
	&& make package/luci-app-switch/compile V=s -j"$(nproc)" \
	&& mkdir /tmp/out \
	&& cp $(find bin -name 'luci-app-switch-[0-9]*.apk') /tmp/out/

# Only the .apk, for `build -o` to write out.
FROM scratch
COPY --from=build /tmp/out/ /
