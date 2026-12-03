package companions

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

// maxSlugBytes bounds the stem in UTF-8 bytes. File names are limited to
// 255 bytes on most file systems; the rest is left for "-NNNN", ".md", and
// the temporary suffix atomicfile adds while writing.
const maxSlugBytes = 150

// Slug returns the file name stem for a companion name: the NFC form with
// letters and digits kept, marks kept only right after a kept letter, digit,
// or mark, ASCII letters lowercased, and every other run turned into "-". It
// is cut to maxSlugBytes at a character boundary, and is "companion" when
// nothing is left. Stems that Windows reserves, and "skill" (SKILL.md is
// never an agent file), get a suffix.
func Slug(name string) string {
	var b strings.Builder
	dash := false
	kept := false
	for _, r := range norm.NFC.String(name) {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r) || (kept && unicode.IsMark(r)):
			if r < utf8.RuneSelf {
				r = unicode.ToLower(r)
			}
			if b.Len()+utf8.RuneLen(r) > maxSlugBytes {
				return finishSlug(b.String())
			}
			b.WriteRune(r)
			dash = false
			kept = true
		case unicode.IsMark(r):
			// A mark after something dropped (such as the variation
			// selector of an emoji) is dropped with it.
		default:
			kept = false
			if !dash {
				b.WriteByte('-')
				dash = true
			}
		}
	}
	return finishSlug(b.String())
}

func finishSlug(out string) string {
	out = strings.Trim(out, "-.")
	if out == "" {
		return "companion"
	}
	if reservedStem(out) {
		out += "-companion"
	}
	return out
}

func reservedStem(stem string) bool {
	upper := strings.ToUpper(stem)
	switch upper {
	case "CON", "PRN", "AUX", "NUL", "SKILL":
		return true
	}
	if len(upper) == 4 && (strings.HasPrefix(upper, "COM") || strings.HasPrefix(upper, "LPT")) {
		return upper[3] >= '1' && upper[3] <= '9'
	}
	return false
}

// fileKey compares file names the way case-insensitive file systems (APFS,
// NTFS) do closely enough: NFC, then Unicode case folding. macOS returns
// decomposed names, so names read from a directory are normalized too.
func fileKey(name string) string {
	// A Caser is not safe for concurrent use, so each call makes its own.
	return cases.Fold().String(norm.NFC.String(name))
}

// createUnique writes data to the first free name stem.md, stem-2.md, … in
// dir and returns the name. Names already in dir are skipped
// case-insensitively; the exclusive create is the real collision guard.
func createUnique(dir, stem string, data []byte) (string, error) {
	taken := map[string]bool{}
	entries, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	for _, e := range entries {
		taken[fileKey(e.Name())] = true
	}
	for n := 1; n <= 1000; n++ {
		name := stem + ".md"
		if n > 1 {
			name = stem + "-" + strconv.Itoa(n) + ".md"
		}
		if taken[fileKey(name)] {
			continue
		}
		err := atomicCreate(filepath.Join(dir, name), data)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		return name, nil
	}
	return "", fmt.Errorf("no free file name for %s.md", stem)
}
