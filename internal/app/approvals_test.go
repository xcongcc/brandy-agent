package app

import (
	"os"
	"strings"
	"testing"

	"brandy-agent/internal/approvals"
)

func TestApprovalGrantsReportsADamagedFileWithoutGrants(t *testing.T) {
	dir := t.TempDir()
	store := approvals.New(dir)
	svc := &Service{}
	SetApprovalGrants(svc, store)
	ws := t.TempDir()
	if err := store.Add(approvals.Grant{Workspace: ws, Tool: "bash", Command: "npm install"}); err != nil {
		t.Fatal(err)
	}
	got, err := svc.ApprovalGrants()
	if err != nil || len(got.Grants) != 1 || got.Damaged != "" {
		t.Fatalf("ApprovalGrants = %+v, %v", got, err)
	}
	if err := svc.RevokeApprovalGrant(ws, "bash", "npm install"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(store.Path(), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err = svc.ApprovalGrants()
	if err != nil || len(got.Grants) != 0 || !strings.Contains(got.Damaged, "damaged") {
		t.Fatalf("damaged ApprovalGrants = %+v, %v", got, err)
	}
	if err := svc.ClearApprovalGrants(); err != nil {
		t.Fatal(err)
	}
	if got, err := svc.ApprovalGrants(); err != nil || got.Damaged != "" || len(got.Grants) != 0 {
		t.Fatalf("after Clear = %+v, %v", got, err)
	}
}

func TestApprovalGrantsWithoutAStore(t *testing.T) {
	svc := &Service{}
	if got, err := svc.ApprovalGrants(); err != nil || got.Grants == nil || len(got.Grants) != 0 {
		t.Fatalf("ApprovalGrants = %+v, %v", got, err)
	}
	if svc.RevokeApprovalGrant("/a", "bash", "ls") == nil || svc.ClearApprovalGrants() == nil {
		t.Fatal("changes without a store succeeded")
	}
}
