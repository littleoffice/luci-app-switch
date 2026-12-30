#
# Minimal read-only switch dashboard for LuCI
# SPDX-License-Identifier: Apache-2.0
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=Read-only switch dashboard (faceplate + status)
LUCI_DEPENDS:=+luci-base +ip-bridge +ethtool
LUCI_PKGARCH:=all

PKG_NAME:=luci-app-switch
PKG_VERSION:=0.10.2
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=littleoffice <littleoffice41@proton.me>

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
