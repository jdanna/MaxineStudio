#!/bin/sh
# Builds the small ffmpeg that writes the emulator's video captures, into build-ffmpeg/<platform>-<arch>/ (gitignored).
# npm run build:ffmpeg runs it, and npm run vendor copies the result into the package. FFMPEG_OUT changes the folder.
#
# Twin: scripts/build-ffmpeg.sh in https://github.com/jdanna/BVE9100. Both have the same layout: a pinned commit that
# git checks, a build key, the same output folder and the same notice files. Only the licence setting and the configure
# options differ, on purpose.
#
# Licence: LGPL only, on every system. It has only ProRes and what feeds it, so it needs no other libraries. Never add
# --enable-gpl: that would change the licence of what the app ships. This script and vendor-emulator.mjs both refuse it.
# MAXINE_TARGET=windows cross-compiles it for Windows x64 with mingw, in emulator/Dockerfile.windows.
set -eu

# What to build
FFMPEG_TAG=n7.1.5
FFMPEG_COMMIT=3a0867c2bfda4a4d4309ca1a8cbdc6175e67f587   # the tag's commit; git checks that the source is exactly this
PROGRAMS="ffmpeg"

# For what system
ROOT=$(cd "$(dirname "$0")/.." && pwd)
LICENCE=lgpl
EXE=
case "$(uname -s)" in
  Darwin) PLATFORM=darwin ;;
  MINGW* | MSYS*) PLATFORM=win32 EXE=.exe ;;
  *) PLATFORM=linux ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) ARCH=arm64 ;;
  *) ARCH=x64 ;;
esac
[ "${MAXINE_TARGET:-}" = windows ] && PLATFORM=win32 ARCH=x64 EXE=.exe
OUT=${FFMPEG_OUT:-$ROOT/build-ffmpeg/$PLATFORM-$ARCH}
WORK=$OUT/work

# How
set -- --disable-everything --disable-autodetect --disable-doc --disable-debug --disable-network \
  --disable-ffplay --disable-ffprobe --disable-avdevice \
  --enable-protocol=pipe,file --enable-demuxer=rawvideo --enable-decoder=rawvideo \
  --enable-encoder=prores_ks --enable-muxer=mov \
  --enable-filter=split,scale,format,setparams,setsar,alphaextract
if [ "${MAXINE_TARGET:-}" = windows ]; then
  set -- "$@" --enable-cross-compile --target-os=mingw32 --arch=x86_64 --cross-prefix=x86_64-w64-mingw32- --extra-ldflags=-static
fi
# Assembly only speeds it up. The packaged builds have nasm.
command -v nasm >/dev/null || set -- "$@" --disable-x86asm
case " $* " in
  *" --enable-gpl "*) echo "build-ffmpeg.sh: --enable-gpl would put the app under the GPL. MAXINE Studio ships LGPL ffmpeg only." >&2; exit 1 ;;
esac

# Already built?
KEY="$FFMPEG_COMMIT $LICENCE $*"
done=yes
for program in $PROGRAMS; do [ -x "$OUT/$program$EXE" ] || done=no; done
if [ $done = yes ] && [ "$KEY" = "$(cat "$OUT/.build-key" 2>/dev/null)" ]; then
  echo "$OUT is up to date"
  exit 0
fi

fetch() {   # <folder> <repository> <commit>
  rm -rf "$1" && git init -q "$1"
  git -C "$1" fetch -q --depth 1 "$2" "$3"
  git -C "$1" -c advice.detachedHead=false checkout -q FETCH_HEAD
}

JOBS=$(getconf _NPROCESSORS_ONLN)
rm -rf "$OUT" && mkdir -p "$WORK"
fetch "$WORK/ffmpeg" https://github.com/FFmpeg/FFmpeg.git "$FFMPEG_COMMIT"
echo "$FFMPEG_TAG" > "$WORK/ffmpeg/VERSION"
(cd "$WORK/ffmpeg" && ./configure "$@" && make -j"$JOBS")

# The result, with its licence and where its source is
for program in $PROGRAMS; do cp "$WORK/ffmpeg/$program$EXE" "$OUT/"; done
cp "$WORK/ffmpeg/COPYING.LGPLv2.1" "$OUT/FFMPEG-LICENSE.txt"
{
  echo "This app ships $PROGRAMS as a separate program, under the GNU Lesser General Public License, version 2.1 or later"
  echo "(FFMPEG-LICENSE.txt). scripts/build-ffmpeg.sh in https://github.com/jdanna/MaxineStudio built it from unchanged sources:"
  echo "FFmpeg $FFMPEG_TAG, https://github.com/FFmpeg/FFmpeg/tree/$FFMPEG_COMMIT"
  echo "Configured with: $*"
} > "$OUT/FFMPEG-NOTICE.txt"
echo "$KEY" > "$OUT/.build-key"
rm -rf "$WORK"
echo "built: $OUT"
