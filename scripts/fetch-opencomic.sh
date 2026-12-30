#!/usr/bin/env sh
# Puts the OpenComic AI v3 upscale models and the program that runs them
# (upscayl-bin, the model author's ncnn/Vulkan build) into a folder: used by
# docker/Dockerfile and scripts/worker-zip.sh. Both repositories are pinned to
# a commit and every file is checked against its SHA-256.
#
#   scripts/fetch-opencomic.sh linux upscalers/opencomic
set -eu
goos=$1 dir=$2
BIN_COMMIT=875c5649e5b5228419264c8bdc8bb6929175829a
MODELS_COMMIT=d4b4d4e37c7733427a1a8b826d16394703f9a262
bin=https://raw.githubusercontent.com/ollm/opencomic-ai-bin/$BIN_COMMIT
models=https://raw.githubusercontent.com/ollm/opencomic-ai-models/$MODELS_COMMIT

get() { # sha256, url, file
  curl -fsSL --retry 3 -o "$3" "$2"
  if command -v sha256sum >/dev/null 2>&1; then
    echo "$1  $3" | sha256sum -c - >/dev/null
  else
    echo "$1  $3" | shasum -a 256 -c - >/dev/null
  fi || { echo "$2 is not the file expected" >&2; exit 1; }
}

mkdir -p "$dir/models"
case $goos in
  windows) get 19b0bedc1f0c1d2a3f9c1c5ba6a35080c301182288b7f0489aa7836988331a02 "$bin/win/x64/upscayl/upscayl-bin.exe" "$dir/upscayl-bin.exe" ;;
  darwin) get d4ca0843fa0f3fa294f3e6f2dc9738e3a4ab1dfaf3e973ec97a4835aee8a7d25 "$bin/mac/arm64/upscayl/upscayl-bin.app" "$dir/upscayl-bin" ;;
  linux) get f4468fff9b39adcd4d87e8c6d9c3976cac508126e172df19206a01499a76eac0 "$bin/linux/x64/upscayl/upscayl-bin" "$dir/upscayl-bin" ;;
  *) echo "no upscayl-bin for $goos" >&2; exit 1 ;;
esac
chmod +x "$dir"/upscayl-bin*

while read -r sum file; do
  get "$sum" "$models/models/upscale/models/$file" "$dir/models/$file"
done <<'EOF'
5680cf04dcd7080465ca6580a753882d9f2602a44831b861e8b7fa7af15227dc opencomic-ai-upscale-2x-fast-v3.bin
a69d7c802247b22a5466f49f1b0cda27a8357fe9ed98023cd22351b8faf370fe opencomic-ai-upscale-2x-fast-v3.param
5ef6e2ac32dc208be7e773d4e0c60f56217ef4f01072ef65e453caa92cea3647 opencomic-ai-upscale-3x-fast-v3.bin
7b280d82c1bc366a23e24c5c7e92a6f746d0c3e69f8d40901217f26d80249db4 opencomic-ai-upscale-3x-fast-v3.param
d16d8b8a3d7fe0ef5b150eac3cca1194456d5940240899426db0e268d98c2fb6 opencomic-ai-upscale-4x-fast-v3.bin
4d5a836a9832739101d666799effa34a9fa10fb151813ec26b91eb9e7741dbb3 opencomic-ai-upscale-4x-fast-v3.param
a50275687a5a1b2872a34f4196f678698ffe9e57f3ad00a0888bb8d0176e977b opencomic-ai-upscale-2x-balanced-v3.bin
34d6cd0f025bead34740a2d381e4c732446065bfc863938223bbeef07fb0f376 opencomic-ai-upscale-2x-balanced-v3.param
967050365cff3e321a7c2cc0d63215c96f253fbb1333a8750ee4bec3e4afa186 opencomic-ai-upscale-3x-balanced-v3.bin
1a67160147fd3ca07c73f7f8ebd7203ae3086110c1c2a761d775acd9041a95d9 opencomic-ai-upscale-3x-balanced-v3.param
11f5a0e67eaf43edf66b59f0cf22ef09b6ffef5a62bc0dff2df0a7228417cfc9 opencomic-ai-upscale-4x-balanced-v3.bin
ab17238199259e179b0549f97e1258a9071eac586c71958d993e4f88e43a1bd4 opencomic-ai-upscale-4x-balanced-v3.param
EOF
get 18a986a22c65a4f03083721ae14cd595ea27a290740b790a2ee3311822df4ce8 "$models/LICENSE_MODELS" "$dir/models/LICENSE.txt"
