package companions

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/png"
	"testing"
)

func avatarPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewNRGBA(image.Rect(0, 0, w, h))); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func avatarURL(pngBytes []byte) string {
	return avatarPrefix + base64.StdEncoding.EncodeToString(pngBytes)
}

func padPNG(t *testing.T, data []byte, size int) []byte {
	t.Helper()
	const framing = 12 // length, type and CRC of one PNG chunk
	padding := size - len(data) - framing
	if padding < 0 {
		t.Fatal("PNG is too big to pad to requested size")
	}
	iend := data[len(data)-framing:]
	out := make([]byte, 0, size)
	out = append(out, data[:len(data)-framing]...)
	out = binary.BigEndian.AppendUint32(out, uint32(padding))
	chunkStart := len(out)
	out = append(out, "paDd"...)
	out = append(out, make([]byte, padding)...)
	out = binary.BigEndian.AppendUint32(out, crc32.ChecksumIEEE(out[chunkStart:]))
	return append(out, iend...)
}

func TestValidAvatar(t *testing.T) {
	validPNG := avatarPNG(t, 16, 16)
	// The largest canonical base64 URL that fits the cap is less than one
	// encoding quantum below 96 KiB, including the prefix.
	maxRaw := (96*1024 - len(avatarPrefix)) / 4 * 3
	for _, ok := range []string{"", avatarURL(validPNG), avatarURL(padPNG(t, avatarPNG(t, 128, 128), maxRaw))} {
		if err := ValidAvatar(ok); err != nil {
			t.Fatalf("valid avatar rejected: %v", err)
		}
	}
	badCRC := bytes.Clone(validPNG)
	badCRC[len(badCRC)-1] ^= 1
	for _, tc := range []struct{ name, avatar string }{
		{"external reference", "https://example.invalid/avatar.png"},
		{"local reference", "file:///avatar.png"},
		{"active type", "data:image/svg+xml;base64,PHN2Zy8+"},
		{"extra media parameter", "data:image/png;charset=utf-8;base64," + base64.StdEncoding.EncodeToString(validPNG)},
		{"oversized URL", avatarURL(padPNG(t, validPNG, maxRaw+1))},
		{"empty base64", avatarPrefix},
		{"bad base64", avatarPrefix + "..!?"},
		{"base64 with newline", avatarPrefix + "\n" + base64.StdEncoding.EncodeToString(validPNG)},
		{"not PNG", avatarURL([]byte("<svg/>"))},
		{"truncated PNG", avatarURL(validPNG[:len(validPNG)-12])},
		{"bad PNG checksum", avatarURL(badCRC)},
		{"trailing PNG bytes", avatarURL(append(bytes.Clone(validPNG), 'x'))},
		{"wide PNG", avatarURL(avatarPNG(t, 129, 1))},
		{"tall PNG", avatarURL(avatarPNG(t, 1, 129))},
	} {
		if ValidAvatar(tc.avatar) == nil {
			t.Errorf("%s: accepted", tc.name)
		}
	}
}
