package backupimport

import (
	"bytes"
	"encoding/binary"
	"strings"
	"testing"

	"howett.net/plist"
)

// binaryPlist writes objects as a binary property list, the first on top.
func binaryPlist(objects ...[]byte) []byte {
	out := []byte("bplist00")
	var offsets []byte
	for _, o := range objects {
		offsets = binary.BigEndian.AppendUint32(offsets, uint32(len(out)))
		out = append(out, o...)
	}
	table := len(out)
	out = append(out, offsets...)
	out = append(out, 0, 0, 0, 0, 0, 0, 4, 2)
	out = binary.BigEndian.AppendUint64(out, uint64(len(objects)))
	out = binary.BigEndian.AppendUint64(out, 0)
	return binary.BigEndian.AppendUint64(out, uint64(table))
}

func list(refs ...uint16) []byte {
	out := []byte{0xA0 | byte(len(refs))}
	for _, r := range refs {
		out = binary.BigEndian.AppendUint16(out, r)
	}
	return out
}

func TestPlistBombs(t *testing.T) {
	// each list names the next one ten times: 10^20 values in 400 bytes
	var bomb [][]byte
	for i := range uint16(20) {
		n := i + 1
		bomb = append(bomb, list(n, n, n, n, n, n, n, n, n, n))
	}
	bomb = append(bomb, []byte{0x09})
	var deep [][]byte
	for i := range uint16(5000) {
		deep = append(deep, list(i+1))
	}
	deep = append(deep, []byte{0x09})
	for name, data := range map[string][]byte{
		"many times over": binaryPlist(bomb...),
		"nested":          binaryPlist(deep...),
		"holds itself":    binaryPlist(list(0)),
		"past the end":    binaryPlist(list(7)),
		"length too long": binaryPlist([]byte{0xAF, 0x13, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF}),
		"cut integer":     binaryPlist([]byte{0xAF}),
		"unknown object":  binaryPlist([]byte{0xF0}),
		"too short":       []byte("bplist00"),
		"nested xml":      []byte("<?xml version=\"1.0\"?><plist>" + strings.Repeat("<array>", 5000)),
		"no offset table": append([]byte("bplist00"), make([]byte, 40)...),
	} {
		if _, err := Parse(data); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// TestPlistSharedValues: writers store equal values once, which is fine.
func TestPlistSharedValues(t *testing.T) {
	chapters := []any{}
	for range 5000 {
		chapters = append(chapters, map[string]any{"sourceId": "en.site", "mangaId": "a", "id": "1", "title": "Same"})
	}
	var buf bytes.Buffer
	if err := plist.NewBinaryEncoder(&buf).Encode(map[string]any{"library": []any{}, "chapters": chapters}); err != nil {
		t.Fatal(err)
	}
	if err := checkPlist(buf.Bytes()); err != nil {
		t.Fatal(err)
	}
}
