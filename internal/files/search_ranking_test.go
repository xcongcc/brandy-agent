package files

import (
	"fmt"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"
)

func TestSearchRankingEquivalence(t *testing.T) {
	ws := t.TempDir()
	s := New(nil)
	for _, n := range []int{1000, 10000, 50000} {
		paths := searchPaths(n)
		paths = append(paths, "a/component_DUP.ts", "A/component_DUP.ts", "a/component_DUP.ts", "src/other/component.ts", "src/comp/onent.ts")
		for _, query := range []string{"component", "RareWidget", "zzz", "COMPONENT", "cmpt", "src", ".ts", "", " \t\n", "  component\t"} {
			q := strings.TrimSpace(query)
			type scoredHit struct {
				hit   Hit
				score int
			}
			var ranked []scoredHit
			for _, p := range paths {
				score := rank(p, q)
				if q == "" || score > 0 {
					ranked = append(ranked, scoredHit{Hit{p, filepath.Base(p)}, score})
				}
			}
			if q != "" {
				sort.SliceStable(ranked, func(i, j int) bool {
					a, b := ranked[i], ranked[j]
					if a.score != b.score {
						return a.score > b.score
					}
					return a.hit.Path < b.hit.Path
				})
			}
			for _, limit := range []int{-1, 0, 1, 9, 12, 50, 51} {
				k := limit
				if k <= 0 || k > 50 {
					k = 12
				}
				want := make([]Hit, min(k, len(ranked)))
				for i := range want {
					want[i] = ranked[i].hit
				}
				s.cache[ws+"\x00false"] = cacheEntry{paths, time.Now()}
				got, err := s.Search(ws, query, limit)
				if err != nil || !reflect.DeepEqual(got, want) {
					t.Fatalf("n=%d query=%q limit=%d: got %v, want %v, err=%v", n, query, limit, got, want, err)
				}
			}
		}
	}
}

func TestSearchBoundedRankingAllocations(t *testing.T) {
	ws := t.TempDir()
	s := New(nil)
	// Lowercase paths isolate ranking retention from case-folding allocations.
	paths := make([]string, 10000)
	for i := range paths {
		paths[i] = fmt.Sprintf("src/module/component_%05d.ts", len(paths)-i)
	}
	for _, limit := range []int{9, 50} {
		s.cache[ws+"\x00false"] = cacheEntry{paths, time.Now()}
		allocs := testing.AllocsPerRun(5, func() {
			hits, err := s.Search(ws, "component", limit)
			if err != nil || len(hits) != limit {
				t.Fatalf("limit=%d: got %d hits, err=%v", limit, len(hits), err)
			}
		})
		t.Logf("limit=%d: %.0f allocations/search", limit, allocs)
		if allocs > 16 {
			t.Errorf("limit=%d: %.0f allocations/search, want <= 16", limit, allocs)
		}
	}
}
