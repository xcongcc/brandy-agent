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

const maxSlug = 64

// Slug returns the file name stem for a companion name: the NFC form with
// letters, digits, and marks kept, ASCII letters lowercased, and every other
// run turned into "-". It is "companion" when nothing is left. Stems that
// Windows reserves, and "skill" (SKILL.md is never an agent file), get a
// suffix.
func Slug(name string) string {
	var b strings.Builder
	dash := false
	for _, r := range norm.NFC.String(name) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r) {
			if r < utf8.RuneSelf {
				r = unicode.ToLower(r)
			}
			b.WriteRune(r)
			dash = false
		} else if !dash {
			b.WriteByte('-')
			dash = true
		}
	}
	out := strings.Trim(b.String(), "-.")
	if utf8.RuneCountInString(out) > maxSlug {
		out = strings.Trim(string([]rune(out)[:maxSlug]), "-.")
	}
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
