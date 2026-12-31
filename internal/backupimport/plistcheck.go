package backupimport

import (
	"bytes"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"io"
)

// A binary property list refers to its objects by number, so a small file
// can name one list many times over, in lists named many times themselves,
// and grow without end when it's decoded into a tree. Deep nesting runs the
// decoder out of stack, which can't be recovered from. Both are measured
// before anything is decoded.
const (
	maxPlistDepth = 64
	// maxPlistNodes is far above a real backup: a chapter is about 30.
	maxPlistNodes = 20_000_000
)

var (
	errPlistBroken = errors.New("broken property list")
	errPlistLarge  = errors.New("the property list is nested too deeply or holds too much")
)

func checkPlist(data []byte) error {
	if bytes.HasPrefix(data, []byte("bplist")) {
		return checkBinaryPlist(data)
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	depth := 0
	for {
		t, err := dec.RawToken()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		switch t.(type) {
		case xml.StartElement:
			if depth++; depth > maxPlistDepth {
				return errPlistLarge
			}
		case xml.EndElement:
			depth--
		}
	}
}

// plistWalk measures a binary property list: how many values each object
// unpacks to and how deep it goes.
type plistWalk struct {
	body              []byte // the objects
	offsets           []byte // where each one starts
	offsetSize, refSz int
	seen              map[uint64]plistSize
}

type plistSize struct {
	nodes uint64
	depth int
}

func checkBinaryPlist(data []byte) error {
	const header, trailer = 8, 32
	if len(data) < header+trailer {
		return errPlistBroken
	}
	end := uint64(len(data) - trailer)
	t := data[end:]
	w := plistWalk{offsetSize: int(t[6]), refSz: int(t[7]), seen: map[uint64]plistSize{}}
	count, top, table := binary.BigEndian.Uint64(t[8:]), binary.BigEndian.Uint64(t[16:]), binary.BigEndian.Uint64(t[24:])
	if w.offsetSize < 1 || w.offsetSize > 8 || w.refSz < 1 || w.refSz > 8 || table < header || table > end ||
		count > (end-table)/uint64(w.offsetSize) || top >= count {
		return errPlistBroken
	}
	w.body, w.offsets = data[:table], data[table:table+count*uint64(w.offsetSize)]
	_, err := w.measure(top, 1)
	return err
}

func bigEndian(b []byte) (n uint64) {
	for _, c := range b {
		n = n<<8 | uint64(c)
	}
	return n
}

func (w *plistWalk) measure(object uint64, depth int) (plistSize, error) {
	if depth > maxPlistDepth {
		return plistSize{}, errPlistLarge // also a list that holds itself
	}
	if s, ok := w.seen[object]; ok {
		if depth+s.depth-1 > maxPlistDepth {
			return s, errPlistLarge
		}
		return s, nil
	}
	if object >= uint64(len(w.offsets)/w.offsetSize) {
		return plistSize{}, errPlistBroken
	}
	at := object * uint64(w.offsetSize)
	off := bigEndian(w.offsets[at : at+uint64(w.offsetSize)])
	if off >= uint64(len(w.body)) {
		return plistSize{}, errPlistBroken
	}
	tag := w.body[off]
	kind, n := tag>>4, uint64(tag&0x0F)
	off++
	if n == 0x0F && kind >= 4 { // the length follows as an integer
		if off >= uint64(len(w.body)) {
			return plistSize{}, errPlistBroken
		}
		size := uint64(1) << (w.body[off] & 0x0F)
		if off++; size > 8 || off+size > uint64(len(w.body)) {
			return plistSize{}, errPlistBroken
		}
		n = bigEndian(w.body[off : off+size])
		off += size
	}
	out := plistSize{nodes: 1, depth: 1}
	switch kind {
	case 0x4: // data is copied every time it's named
		if n > uint64(len(w.body)) {
			return out, errPlistBroken
		}
		out.nodes += n / 64
	case 0xA, 0xD: // a list, or a dictionary's keys and then its values
		left := (uint64(len(w.body)) - off) / uint64(w.refSz)
		if n > left || (kind == 0xD && n > left/2) {
			return out, errPlistBroken
		}
		if kind == 0xD {
			n *= 2
		}
		for i := range n {
			at := off + i*uint64(w.refSz)
			s, err := w.measure(bigEndian(w.body[at:at+uint64(w.refSz)]), depth+1)
			if err != nil {
				return out, err
			}
			out.nodes += s.nodes
			out.depth = max(out.depth, s.depth+1)
			if out.nodes > maxPlistNodes {
				return out, errPlistLarge
			}
		}
	}
	w.seen[object] = out
	return out, nil
}
