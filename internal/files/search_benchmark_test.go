package files

import (
	"fmt"
	"math/rand"
	"testing"
	"time"
)

func searchPaths(n int) []string {
	paths := make([]string, n)
	for i := range paths {
		name := fmt.Sprintf("component_%05d.ts", i)
		if i%101 == 0 {
			name = fmt.Sprintf("RareWidget_%05d.ts", i)
		}
		if i%17 == 0 {
			name = fmt.Sprintf("my_component_%05d.ts", i)
		}
		paths[i] = fmt.Sprintf("src/module_%03d/%s", i%97, name)
	}
	rand.New(rand.NewSource(42)).Shuffle(n, func(i, j int) { paths[i], paths[j] = paths[j], paths[i] })
	return paths
}

var benchmarkSearchHits []Hit

func BenchmarkWarmFileSearch(b *testing.B) {
	for _, n := range []int{1000, 10000, 50000} {
		for _, q := range []string{"component", "RareWidget", "zzz"} {
			for _, k := range []int{9, 50} {
				b.Run(fmt.Sprintf("%d/%s/%d", n, q, k), func(b *testing.B) {
					ws := b.TempDir()
					s := New(nil)
					s.cache[ws+"\x00false"] = cacheEntry{searchPaths(n), time.Now()}
					b.ReportAllocs()
					for b.Loop() {
						var err error
						benchmarkSearchHits, err = s.Search(ws, q, k)
						if err != nil {
							b.Fatal(err)
						}
					}
				})
			}
		}
	}
}
