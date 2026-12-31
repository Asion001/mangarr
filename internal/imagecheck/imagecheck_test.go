package imagecheck

import (
	"bytes"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func encode(t *testing.T, format string, w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(1, 1, color.White)
	var buf bytes.Buffer
	var err error
	if format == "png" {
		err = png.Encode(&buf, img)
	} else {
		err = jpeg.Encode(&buf, img, nil)
	}
	if err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestDetect(t *testing.T) {
	info, err := Detect(encode(t, "png", 40, 60))
	if err != nil || info.Format != "png" || info.Width != 40 || info.Height != 60 {
		t.Fatalf("png: %+v %v", info, err)
	}
	info, err = Detect(encode(t, "jpeg", 30, 20))
	if err != nil || info.Format != "jpeg" || info.Width != 30 {
		t.Fatalf("jpeg: %+v %v", info, err)
	}
	if _, err := Detect([]byte("  <!DOCTYPE html><html><body>Cloudflare</body></html>")); err != ErrHTML {
		t.Fatalf("html: %v", err)
	}
	if _, err := Detect(nil); err != ErrEmpty {
		t.Fatalf("empty: %v", err)
	}
	truncated := encode(t, "png", 40, 60)[:20]
	if _, err := Detect(truncated); err == nil {
		t.Fatal("expected error for truncated png")
	}
}

func TestModernFormats(t *testing.T) {
	for file, want := range map[string]Info{
		"gray.avif":          {Format: "avif", Width: 300, Height: 450},
		"color.avif":         {Format: "avif", Width: 300, Height: 450},
		"page.jxl":           {Format: "jxl", Width: 300, Height: 450},
		"page-from-jpeg.jxl": {Format: "jxl", Width: 300, Height: 450}, // container with jbrd + jxlc
	} {
		data, err := os.ReadFile(filepath.Join("testdata", file))
		if err != nil {
			t.Fatal(err)
		}
		got, err := Detect(data)
		if err != nil || got != want {
			t.Errorf("%s: got %+v, %v; want %+v", file, got, err, want)
		}
	}
}

func TestTruncated(t *testing.T) {
	img := image.NewGray(image.Rect(0, 0, 64, 64))
	for i := range img.Pix {
		img.Pix[i] = uint8(i * 7)
	}
	var j, p bytes.Buffer
	if err := jpeg.Encode(&j, img, nil); err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(&p, img); err != nil {
		t.Fatal(err)
	}
	webp := append([]byte("RIFF\x20\x00\x00\x00WEBPVP8 "), make([]byte, 24)...) // RIFF size 32: 40 bytes in all
	for _, c := range []struct {
		format string
		data   []byte
	}{{"jpeg", j.Bytes()}, {"png", p.Bytes()}, {"webp", webp}} {
		if Truncated(c.format, c.data) {
			t.Errorf("a whole %s is cut off", c.format)
		}
		if cut := c.data[:len(c.data)*3/4]; !Truncated(c.format, cut) {
			t.Errorf("a %s cut at 3/4 passes", c.format)
		}
		if _, err := Detect(c.data[:len(c.data)*3/4]); err != nil && c.format == "jpeg" {
			t.Errorf("a cut jpeg's header still reads: %v", err)
		}
	}
}

// TestBrokenJXL: a container box that claims more than the file holds, up
// to the largest size there is, is read as far as it goes.
func TestBrokenJXL(t *testing.T) {
	for _, size := range []uint64{0, 3, 20, 1 << 40, 1 << 63, 1<<64 - 1, 1<<63 - 17} {
		data := []byte{0, 0, 0, 0x0C, 'J', 'X', 'L', ' ', 0x0D, 0x0A, 0x87, 0x0A, 0, 0, 0, 1, 'j', 'x', 'l', 'c'}
		data = binary.BigEndian.AppendUint64(data, size)
		data = append(data, 0xFF, 0x0A, 1, 2, 3, 4)
		if _, err := Detect(data); err != nil {
			t.Errorf("size %d: %v", size, err)
		}
	}
}

// TestTooLarge: a small file that claims an enormous image isn't a page.
func TestTooLarge(t *testing.T) {
	data := encode(t, "png", 40, 60)
	binary.BigEndian.PutUint32(data[16:], 60000)
	binary.BigEndian.PutUint32(data[20:], 60000)
	binary.BigEndian.PutUint32(data[29:], crc32.ChecksumIEEE(data[12:29]))
	if _, err := DetectPage(data); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("a 3600 megapixel page: %v", err)
	}
	if _, err := DetectPage(encode(t, "png", 40, 60)); err != nil {
		t.Fatal(err)
	}
	if (Info{Width: 1600, Height: 65535}).TooLarge() {
		t.Error("a tall strip is refused")
	}
}
