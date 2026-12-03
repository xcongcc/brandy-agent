package auth

import (
	"slices"
	"strings"
	"testing"
	"unicode/utf16"
)

// decodeBlock splits an environment block into its entries and checks the
// terminating NULs.
func decodeBlock(t *testing.T, block []uint16) []string {
	t.Helper()
	if len(block) < 2 || block[len(block)-1] != 0 || block[len(block)-2] != 0 {
		t.Fatalf("block does not end in two NULs: %v", block)
	}
	s := string(utf16.Decode(block[:len(block)-2]))
	return strings.Split(s, "\x00")
}

func TestEnvironmentBlock(t *testing.T) {
	for _, tc := range []struct {
		name string
		env  []string
		want []string
	}{
		{
			name: "later entry wins in place, keys without case",
			env:  []string{"Path=a", "TERM=dumb", "PATH=b", "SystemRoot=C:\\Windows"},
			want: []string{"PATH=b", "TERM=dumb", "SystemRoot=C:\\Windows"},
		},
		{
			name: "SYSTEMROOT added when missing",
			env:  []string{"A=1"},
			want: []string{"A=1", "SYSTEMROOT=C:\\Win"},
		},
		{
			name: "drive entries and non-ASCII values kept",
			env:  []string{"=C:=C:\\work", "=D:=D:\\", "NAME=中文", "SYSTEMROOT=x"},
			want: []string{"=C:=C:\\work", "=D:=D:\\", "NAME=中文", "SYSTEMROOT=x"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			block, err := environmentBlock(tc.env, "C:\\Win")
			if err != nil {
				t.Fatal(err)
			}
			if got := decodeBlock(t, block); !slices.Equal(got, tc.want) {
				t.Fatalf("entries = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestEnvironmentBlockRejectsNUL(t *testing.T) {
	if _, err := environmentBlock([]string{"A=1\x00B=2"}, "C:\\Win"); err == nil {
		t.Fatal("an entry with NUL was accepted")
	}
}
