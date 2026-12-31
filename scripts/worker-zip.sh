#!/usr/bin/env sh
# Builds the desktop worker zip for one platform: mangarr-worker with the
# ncnn upscalers in upscalers/, the native encoders (avifenc, cwebp, and
# cjxl on Linux) in encoders/ and ONNX Runtime (for finding moods in pages)
# in onnxruntime/ next to it, the layout the program looks for.
#
#   scripts/worker-zip.sh windows amd64 dist   -> dist/mangarr-worker-windows-amd64.zip
#                                                 dist/mangarr-worker-windows-amd64.zip.sha256
#
# The checksum is what a worker checks the zip against before it updates
# itself (internal/workerupdate).
#
# VERSION, BUILD, COMMIT, UPDATE_URL and IMAGE are stamped in when set. The upscaler versions
# match docker/Dockerfile; the encoders are the projects' own release builds.
set -eu
goos=$1 goarch=$2 out=${3:-dist}
cd "$(dirname "$0")/.."

WAIFU2X_VERSION=20250915
REALCUGAN_VERSION=20220728
REALESRGAN_RELEASE=v0.2.5.0
REALESRGAN_VERSION=20220424
LIBAVIF_VERSION=1.4.2
LIBWEBP_VERSION=1.6.0
LIBJXL_VERSION=0.11.1
ONNXRUNTIME_VERSION=1.23.2
ONNXRUNTIME_SHA256=25fe172f7fcdf34f2b5b02c8b997f6b88abc282956849d4af4335af23d0c4e4a
case $goos in
  windows) plat=windows cugan=windows esr=windows avif=windows webp=windows-x64 ort=win-x64 exe=.exe ;;
  darwin) plat=macos cugan=macos esr=macos avif=macOS webp=mac-arm64 ort=osx-arm64 exe= ;;
  linux) plat=linux cugan=ubuntu esr=ubuntu avif=linux webp=linux-x86-64 ort=linux-x64 exe= ;;
  *) echo "no worker zip for $goos" >&2; exit 1 ;;
esac
# what each download has to be: change these with the versions above
case $goos in
  windows)
    WAIFU2X_SHA256=7425be94b94e4c8f37a1e433ac0e0100c43790e2c37418f4b65d8235adfbdc87
    REALCUGAN_SHA256=c6e08d46c11704b1e3a1ada9ddd591cb5005f52f132136c8633ba25def400e01
    REALESRGAN_SHA256=abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d
    LIBAVIF_SHA256=cb2d9fea43dcbab1d0707e3b37eb7b08070ad2fb60a2c188c39ec12382c0484a
    LIBWEBP_SHA256=48886f506b21f62e4661f0f4cbfca19800897c385128e8902542d29a950c93f1 ;;
  darwin)
    WAIFU2X_SHA256=a5b58b239eb3aa030db5464f6759637fe412d8c07891a4346ea57f708b514d42
    REALCUGAN_SHA256=0df908cbb98b480f85897221b96d37b0bdb70f82d81b2c7037fe950dd5c0fa33
    REALESRGAN_SHA256=e0ad05580abfeb25f8d8fb55aaf7bedf552c375b5b4d9bd3c8d59764d2cc333a
    LIBAVIF_SHA256=41f9a3db7b7697aa4f9c83d5e07a1b2e00f28f23676d3f27698eef766689a6b6
    LIBWEBP_SHA256=bc6bf84cc70f3f8574fba797d1e4a7dea4feebe9fa4be919f202413ea2b3b8f2 ;;
  linux)
    WAIFU2X_SHA256=848e0fba55657d34da90b775b8139e9806dc754798b029f95e106ba8850a731f
    REALCUGAN_SHA256=d745174bd04c0232c89d935b74799311008fda06bea4195f61be5f0f3cc087cb
    REALESRGAN_SHA256=e5aa6eb131234b87c0c51f82b89390f5e3e642b7b70f2b9bbe95b6a285a40c96
    LIBAVIF_SHA256=faf58a670ffbfdc0e3559e6d37592cff277c447dd39453f1cd1d7d7f5a20b8ef
    LIBWEBP_SHA256=1c5ffab71efecefa0e3c23516c3a3a1dccb45cc310ae1095c6f14ae268e38067
    LIBJXL_SHA256=7ba87d09f220568a7e84c2a62e9fa8be608443930dec10b2799271d4cf032293 ;;
esac

name=mangarr-worker-$goos-$goarch
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dir=$work/$name
mkdir -p "$dir/upscalers/waifu2x" "$dir/upscalers/realcugan" "$dir/upscalers/realesrgan" "$dir/encoders" "$dir/onnxruntime" "$out"
out=$(cd "$out" && pwd)

pkg=github.com/Asion001/mangarr/internal/version
# onnx: page moods, with ONNX Runtime loaded at run time (on Linux that
# needs glibc)
CGO_ENABLED=0 GOOS=$goos GOARCH=$goarch go build -trimpath -tags "nodynamic onnx" \
  -ldflags "-s -w -X $pkg.Version=${VERSION:-dev} -X $pkg.Build=${BUILD:-local} -X $pkg.Commit=${COMMIT:-unknown} -X $pkg.UpdateURL=${UPDATE_URL:-} -X $pkg.Image=${IMAGE:-}" \
  -o "$dir/mangarr-worker$exe" ./cmd/mangarr-worker

get() { # url, sha256, file: download a file and check it
  curl -fsSL -o "$3" "$1"
  if command -v sha256sum >/dev/null 2>&1; then
    echo "$2  $3" | sha256sum -c -
  else
    echo "$2  $3" | shasum -a 256 -c -
  fi
}

fetch() { # url, folder, sha256: unzip a release into upscalers/<folder>, without its top folder
  get "$1" "$3" "$work/z.zip"
  rm -rf "$work/z" && mkdir "$work/z" && unzip -q "$work/z.zip" -d "$work/z"
  src=$work/z
  if [ "$(ls "$src" | wc -l)" -eq 1 ] && [ -d "$src/$(ls "$src")" ]; then src=$src/$(ls "$src"); fi
  # the demo images and video aren't needed
  rm -f "$src"/*.jpg "$src"/*.png "$src"/*.mp4
  cp -R "$src"/. "$dir/upscalers/$2/"
}
fetch "https://github.com/nihui/waifu2x-ncnn-vulkan/releases/download/$WAIFU2X_VERSION/waifu2x-ncnn-vulkan-$WAIFU2X_VERSION-$plat.zip" waifu2x "$WAIFU2X_SHA256"
fetch "https://github.com/nihui/realcugan-ncnn-vulkan/releases/download/$REALCUGAN_VERSION/realcugan-ncnn-vulkan-$REALCUGAN_VERSION-$cugan.zip" realcugan "$REALCUGAN_SHA256"
fetch "https://github.com/xinntao/Real-ESRGAN/releases/download/$REALESRGAN_RELEASE/realesrgan-ncnn-vulkan-$REALESRGAN_VERSION-$esr.zip" realesrgan "$REALESRGAN_SHA256"
./scripts/fetch-opencomic.sh "$goos" "$dir/upscalers/opencomic"
# upscayl-bin.exe needs the OpenMP library the other tools come with
[ "$goos" != windows ] || cp "$dir/upscalers/waifu2x/vcomp140.dll" "$dir/upscalers/opencomic/"
# only the models mangarr offers (internal/upscaler/engines.go)
rm -rf "$dir/upscalers/waifu2x/models-upconv_7_photo" "$dir/upscalers/realcugan/models-pro" "$dir/upscalers/realcugan/models-nose" \
  "$dir/upscalers/realesrgan/models/realesrgan-x4plus."*
chmod +x "$dir"/upscalers/*/*-ncnn-vulkan* 2>/dev/null || true

# native encoders: several times faster than the built-in AVIF encoder, and
# they use every core on tall pages
get "https://github.com/AOMediaCodec/libavif/releases/download/v$LIBAVIF_VERSION/$avif-artifacts.zip" "$LIBAVIF_SHA256" "$work/a.zip"
unzip -q -j -o "$work/a.zip" "avifenc$exe" -d "$dir/encoders"
if [ "$goos" = windows ]; then
  get "https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-$LIBWEBP_VERSION-$webp.zip" "$LIBWEBP_SHA256" "$work/w.zip"
  unzip -q -j -o "$work/w.zip" "*/bin/cwebp.exe" -d "$dir/encoders"
else
  get "https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-$LIBWEBP_VERSION-$webp.tar.gz" "$LIBWEBP_SHA256" "$work/w.tar.gz"
  tar -xzf "$work/w.tar.gz" -C "$work" --wildcards "*/bin/cwebp"
  cp "$work"/libwebp-*/bin/cwebp "$dir/encoders/"
fi
if [ "$goos" = linux ]; then # libjxl publishes a static cjxl for Linux only
  get "https://github.com/libjxl/libjxl/releases/download/v$LIBJXL_VERSION/jxl-linux-x86_64-static-v$LIBJXL_VERSION.tar.gz" "$LIBJXL_SHA256" "$work/j.tar.gz"
  tar -xzf "$work/j.tar.gz" -C "$work" tools/cjxl
  cp "$work/tools/cjxl" "$dir/encoders/"
fi
chmod +x "$dir"/encoders/* 2>/dev/null || true

# ONNX Runtime's shared library alone, from Microsoft's official NuGet
# package (the GitHub release archives stopped being downloadable)
get "https://www.nuget.org/api/v2/package/Microsoft.ML.OnnxRuntime/$ONNXRUNTIME_VERSION" "$ONNXRUNTIME_SHA256" "$work/ort.nupkg"
case $goos in
  windows) lib=onnxruntime.dll ;;
  darwin) lib=libonnxruntime.dylib ;;
  *) lib=libonnxruntime.so ;;
esac
unzip -q -j -o "$work/ort.nupkg" "runtimes/$ort/native/$lib" -d "$dir/onnxruntime"
unzip -q -p "$work/ort.nupkg" LICENSE > "$dir/onnxruntime/LICENSE.txt"

cat > "$dir/README.txt" <<'EOF'
mangarr worker

1. On the mangarr server: System -> Workers -> Add worker, and copy the key.
2. Start mangarr-worker. Its status page opens in the browser
   (http://127.0.0.1:8790): enter the server address and the key there.

The upscalers folder holds waifu2x, Real-CUGAN and Real-ESRGAN (ncnn/Vulkan
builds by nihui and xinntao) and OpenComic AI (by ollm); the encoders folder holds avifenc (libavif),
cwebp (libwebp) and on Linux cjxl (libjxl); the onnxruntime folder holds
ONNX Runtime, which finds moods in pages for soundtracks (the Moods role;
the model, about 150 MB, is downloaded the first time). Keep the folders
next to the program. Their licences are in THIRD_PARTY_NOTICES.md.
macOS: run `xattr -dr com.apple.quarantine` on this folder once first.
More: docs/setup.md, "A worker on a desktop", in the mangarr repository.
EOF

cp LICENSE THIRD_PARTY_NOTICES.md "$dir/"

rm -f "$out/$name.zip"
(cd "$work" && zip -qr -9 "$out/$name.zip" "$name")
if command -v sha256sum >/dev/null 2>&1; then sum=$(sha256sum "$out/$name.zip"); else sum=$(shasum -a 256 "$out/$name.zip"); fi
echo "${sum%% *}  $name.zip" > "$out/$name.zip.sha256"
echo "$out/$name.zip"
