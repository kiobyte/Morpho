#!/usr/bin/env bash
# Keep using the real FFmpeg for every supported codec, as on a minimal Homebrew installation.
set -euo pipefail
export MUTABO_BIN_DIR
MUTABO_BIN_DIR=$(mktemp -d)
trap 'rm -rf -- "$MUTABO_BIN_DIR"' EXIT
cat > "$MUTABO_BIN_DIR/ffmpeg" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
case " $* " in
  *' -encoders '*) ffmpeg "$@" | grep -v -w libvorbis ;;
  *' libvorbis '*) echo "Unexpected request for libvorbis" >&2; exit 1 ;;
  *) echo "$*" >> "$MUTABO_BIN_DIR/conversions"; exec ffmpeg "$@" ;;
esac
SH
chmod +x "$MUTABO_BIN_DIR/ffmpeg"
node --test --test-concurrency=1 \
  --test-name-pattern='adjusts sample and bit rates|available audio codecs|takes cover, title and artist|takes recordings of any quality' \
  tests/{images-media,engines-matrix,detection-and-fidelity,damaged-and-odd-files}.test.mjs
# Guard against a stale filter or a blanket skip of media tests.
grep -qw libopus "$MUTABO_BIN_DIR/conversions"
grep -qw libmp3lame "$MUTABO_BIN_DIR/conversions"
