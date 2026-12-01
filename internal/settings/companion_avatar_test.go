package settings

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

const testAvatarPrefix = "data:image/png;base64,"

func avatarPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewNRGBA(image.Rect(0, 0, w, h))); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func avatarURL(pngBytes []byte) string {
	return testAvatarPrefix + base64.StdEncoding.EncodeToString(pngBytes)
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

func TestCompanionAvatarLifecycle(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	// The largest canonical base64 URL that fits the cap is less than one
	// encoding quantum below 96 KiB, including the prefix.
	maxRaw := (96*1024 - len(testAvatarPrefix)) / 4 * 3
	initialAvatar := avatarURL(padPNG(t, avatarPNG(t, 128, 128), maxRaw))
	created, err := s.SaveCompanion("", "Name", "Prompt", initialAvatar)
	if err != nil {
		t.Fatal(err)
	}
	assertSaved := func(avatar string) {
		t.Helper()
		reopened, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		cfg := reopened.Snapshot()
		want := Companion{ID: created.ID, Name: "Name", Prompt: "Prompt", Avatar: avatar}
		if len(cfg.Companions) != 1 || cfg.Companions[0] != want {
			t.Fatal("avatar save did not round-trip")
		}
		data, err := os.ReadFile(reopened.Path())
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(data, []byte(`"avatar":`)) != (avatar != "") {
			t.Fatal("avatar presence in settings does not match saved companion")
		}
	}
	if created.Avatar != initialAvatar {
		t.Fatal("new companion did not return the expected avatar")
	}
	assertSaved(initialAvatar)
	replacement := avatarURL(avatarPNG(t, 8, 8))
	updated, err := s.SaveCompanion(created.ID, "Name", "Prompt", replacement)
	if err != nil || updated.Avatar != replacement {
		t.Fatalf("replacing avatar: %+v, %v", updated, err)
	}
	assertSaved(replacement)
	updated, err = s.SaveCompanion(created.ID, "Name", "Prompt", "")
	if err != nil || updated.Avatar != "" {
		t.Fatalf("removing avatar: %+v, %v", updated, err)
	}
	assertSaved("")
}

func TestCompanionAvatarLoad(t *testing.T) {
	for _, tc := range []struct{ name, avatarField string }{
		{"legacy field absent", ""},
		{"invalid stored avatar", `,"avatar":"https://example.invalid/avatar.png"`},
		{"malformed stored field", `,"avatar":{"url":"https://example.invalid/avatar.png"}`},
		{"null stored field", `,"avatar":null`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			const id = "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535"
			data := `{"version":4,"companions":[{"id":"` + id + `","name":"Name","prompt":"Prompt"` + tc.avatarField + `}]}`
			if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(data), 0o600); err != nil {
				t.Fatal(err)
			}
			s, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			cfg := s.Snapshot()
			want := Companion{ID: id, Name: "Name", Prompt: "Prompt"}
			if cfg.Version != Version || len(cfg.Companions) != 1 || cfg.Companions[0] != want {
				t.Fatalf("expected the current schema and existing companion without avatar: %+v", cfg)
			}
			serialized, err := json.Marshal(cfg.Companions[0])
			if err != nil {
				t.Fatal(err)
			}
			if bytes.Contains(serialized, []byte(`"avatar"`)) {
				t.Fatalf("empty avatar should be omitted: %s", serialized)
			}
		})
	}
}

func TestInvalidCompanionAvatarDoesNotPublishChanges(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	validPNG := avatarPNG(t, 16, 16)
	original, err := s.SaveCompanion("", "Name", "Prompt", avatarURL(validPNG))
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	badCRC := bytes.Clone(validPNG)
	badCRC[len(badCRC)-1] ^= 1
	firstTooLarge := (96*1024-len(testAvatarPrefix))/4*3 + 1
	for _, tc := range []struct{ name, avatar string }{
		{"external reference", "https://example.invalid/avatar.png"},
		{"local reference", "file:///avatar.png"},
		{"active type", "data:image/svg+xml;base64,PHN2Zy8+"},
		{"extra media parameter", "data:image/png;charset=utf-8;base64," + base64.StdEncoding.EncodeToString(validPNG)},
		{"oversized URL", avatarURL(padPNG(t, validPNG, firstTooLarge))},
		{"empty base64", testAvatarPrefix},
		{"bad base64", testAvatarPrefix + "..!?"},
		{"base64 with newline", testAvatarPrefix + "\n" + base64.StdEncoding.EncodeToString(validPNG)},
		{"not PNG", avatarURL([]byte("<svg/>"))},
		{"truncated PNG", avatarURL(validPNG[:len(validPNG)-12])},
		{"bad PNG checksum", avatarURL(badCRC)},
		{"trailing PNG bytes", avatarURL(append(bytes.Clone(validPNG), 'x'))},
		{"wide PNG", avatarURL(avatarPNG(t, 129, 1))},
		{"tall PNG", avatarURL(avatarPNG(t, 1, 129))},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, id := range []string{"", original.ID} {
				if _, err := s.SaveCompanion(id, "Changed Name", "Changed Prompt", tc.avatar); err == nil {
					t.Fatalf("accepted invalid avatar for companion %q", id)
				}
			}
			if got := s.Snapshot().Companions; len(got) != 1 || got[0] != original {
				t.Fatal("invalid avatar changed the in-memory settings")
			}
			after, err := os.ReadFile(s.Path())
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(after, before) {
				t.Fatal("invalid avatar changed settings on disk")
			}
		})
	}
}
