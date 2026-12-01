package auth

import (
	"reflect"
	"slices"
	"testing"
)

func TestBoundAuthSurfaceIsAllowlisted(t *testing.T) {
	typ := reflect.TypeFor[*Manager]()
	var got []string
	for i := range typ.NumMethod() {
		got = append(got, typ.Method(i).Name)
	}
	slices.Sort(got)
	want := []string{"Cancel", "Resize", "Start", "Write"}
	if !slices.Equal(got, want) {
		t.Fatalf("bound Auth methods = %v, want %v", got, want)
	}
}
