package files

import (
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestSearchNativeQuerySeparators(t *testing.T) {
	ws := t.TempDir()
	s := New(nil)
	const slash = `src/widgets/button.ts`
	const backslash = `src\widgets\button.ts`
	paths := []string{slash, "src/widgets/button.test.ts"}
	wantSlash := []Hit{{Path: slash, Name: "button.ts"}, {Path: "src/widgets/button.test.ts", Name: "button.test.ts"}}
	wantBackslash := wantSlash
	wantMixed := wantSlash
	if filepath.Separator != '\\' {
		paths = append(paths, backslash)
		wantBackslash = []Hit{{Path: backslash, Name: backslash}}
		wantMixed = []Hit{}
	}
	for _, tc := range []struct {
		query string
		want  []Hit
	}{
		{slash, wantSlash},
		{backslash, wantBackslash},
		{`  src\widgets/button.ts `, wantMixed},
	} {
		s.cache[ws+"\x00false"] = cacheEntry{paths, time.Now()}
		got, err := s.Search(ws, tc.query, 50)
		if err != nil || !reflect.DeepEqual(got, tc.want) {
			t.Errorf("query=%q: got %v, want %v, err=%v", tc.query, got, tc.want, err)
		}
	}
}
