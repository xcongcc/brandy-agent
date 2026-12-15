package main

import "testing"

func TestPageLoadsClosesSessionsOnEveryReload(t *testing.T) {
	closed := 0
	loads := &pageLoads{closeAll: func() { closed++ }}
	loads.committed()
	if closed != 0 {
		t.Fatalf("the first page load closed sessions %d times", closed)
	}
	loads.committed()
	loads.committed()
	if closed != 2 {
		t.Fatalf("two reloads closed sessions %d times, want 2", closed)
	}
}
