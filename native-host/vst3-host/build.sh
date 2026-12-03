#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
SDK_DIR="$ROOT_DIR/vendor/vst3sdk"
BUILD_DIR="$ROOT_DIR/.build"
OUTPUT_DIR="$ROOT_DIR/build"
CXX="${CXX:-clang++}"
ARCH="${ARCH:-$(uname -m)}"
MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-10.15}"
export MACOSX_DEPLOYMENT_TARGET

case "$ARCH" in
  arm64|x86_64) ;;
  *) echo "不支持的 CPU 架构: $ARCH"; exit 1 ;;
esac

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR" "$OUTPUT_DIR"

COMMON_FLAGS=(-std=c++17 -O2 -DNDEBUG -arch "$ARCH" -mmacosx-version-min="$MACOSX_DEPLOYMENT_TARGET" -I"$SDK_DIR" -I"$ROOT_DIR")
SOURCES=(
  "$ROOT_DIR/src/main.cpp"
  "$ROOT_DIR/src/render.cpp"
  "$ROOT_DIR/src/realtime.cpp"
  "$ROOT_DIR/src/gui.mm"
  "$SDK_DIR/base/source/baseiids.cpp"
  "$SDK_DIR/base/source/fbuffer.cpp"
  "$SDK_DIR/base/source/fdebug.cpp"
  "$SDK_DIR/base/source/fdynlib.cpp"
  "$SDK_DIR/base/source/fobject.cpp"
  "$SDK_DIR/base/source/fstreamer.cpp"
  "$SDK_DIR/base/source/fstring.cpp"
  "$SDK_DIR/base/source/timer.cpp"
  "$SDK_DIR/base/source/updatehandler.cpp"
  "$SDK_DIR/base/thread/source/fcondition.cpp"
  "$SDK_DIR/base/thread/source/flock.cpp"
  "$SDK_DIR/pluginterfaces/base/conststringtable.cpp"
  "$SDK_DIR/pluginterfaces/base/coreiids.cpp"
  "$SDK_DIR/pluginterfaces/base/funknown.cpp"
  "$SDK_DIR/pluginterfaces/base/ustring.cpp"
  "$SDK_DIR/public.sdk/source/common/commoniids.cpp"
  "$SDK_DIR/public.sdk/source/common/commonstringconvert.cpp"
  "$SDK_DIR/public.sdk/source/common/openurl.cpp"
  "$SDK_DIR/public.sdk/source/common/readfile.cpp"
  "$SDK_DIR/public.sdk/source/common/threadchecker_mac.mm"
  "$SDK_DIR/public.sdk/source/vst/vstpresetfile.cpp"
  "$SDK_DIR/public.sdk/source/vst/hosting/connectionproxy.cpp"
  "$SDK_DIR/public.sdk/source/vst/hosting/eventlist.cpp"
  "$SDK_DIR/public.sdk/source/vst/hosting/hostclasses.cpp"
  "$SDK_DIR/public.sdk/source/vst/hosting/module.cpp"
  "$SDK_DIR/public.sdk/source/vst/hosting/module_mac.mm"
  "$SDK_DIR/public.sdk/source/vst/hosting/parameterchanges.cpp"
  "$SDK_DIR/public.sdk/source/vst/hosting/pluginterfacesupport.cpp"
  "$SDK_DIR/public.sdk/source/vst/hosting/plugprovider.cpp"
  "$SDK_DIR/public.sdk/source/vst/hosting/processdata.cpp"
  "$SDK_DIR/public.sdk/source/vst/utility/stringconvert.cpp"
  "$SDK_DIR/public.sdk/source/vst/vstinitiids.cpp"
)

for index in "${!SOURCES[@]}"; do
  source="${SOURCES[$index]}"
  object="$BUILD_DIR/$index.o"
  if [[ "$source" == *.mm ]]; then
    "$CXX" "${COMMON_FLAGS[@]}" -fobjc-arc -c "$source" -o "$object"
  else
    "$CXX" "${COMMON_FLAGS[@]}" -c "$source" -o "$object"
  fi
done

"$CXX" -arch "$ARCH" -mmacosx-version-min="$MACOSX_DEPLOYMENT_TARGET" "$BUILD_DIR"/*.o -framework Cocoa -framework CoreFoundation -framework Foundation -o "$BUILD_DIR/chatdaw-vst3-host"
cp "$BUILD_DIR/chatdaw-vst3-host" "$OUTPUT_DIR/chatdaw-vst3-host"
cp "$BUILD_DIR/chatdaw-vst3-host" "$OUTPUT_DIR/chatdaw-vst3-probe"
cp "$BUILD_DIR/chatdaw-vst3-host" "$OUTPUT_DIR/chatdaw-vst3-gui"
echo "VST3 宿主构建完成：$OUTPUT_DIR/chatdaw-vst3-host"
