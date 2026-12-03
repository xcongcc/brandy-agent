package permtest

import (
	"runtime"
	"testing"

	"golang.org/x/sys/windows"
)

const (
	readAccess = windows.FILE_READ_DATA
	// On a directory these rights are FILE_ADD_FILE and
	// FILE_ADD_SUBDIRECTORY.
	writeAccess = windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA
)

// deny adds an entry that denies access to the current user in front of
// path's access control list. A deny entry applies to administrators too, so
// it holds on an elevated CI runner. The owner keeps the right to read and
// change the list, which the restore needs.
func deny(t testing.TB, path string, access windows.ACCESS_MASK) func() error {
	t.Helper()
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatalf("permtest: read the access control list of %s: %v", path, err)
	}
	original, _, err := sd.DACL()
	if err != nil {
		t.Fatalf("permtest: read the access control list of %s: %v", path, err)
	}
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatalf("permtest: current user: %v", err)
	}
	acl, err := windows.ACLFromEntries([]windows.EXPLICIT_ACCESS{{
		AccessPermissions: access,
		AccessMode:        windows.DENY_ACCESS,
		Inheritance:       windows.NO_INHERITANCE,
		Trustee: windows.TRUSTEE{
			TrusteeForm:  windows.TRUSTEE_IS_SID,
			TrusteeType:  windows.TRUSTEE_IS_USER,
			TrusteeValue: windows.TrusteeValueFromSID(user.User.Sid),
		},
	}}, original)
	if err != nil {
		t.Fatalf("permtest: build the access control list: %v", err)
	}
	if err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, acl, nil); err != nil {
		t.Fatalf("permtest: deny access to %s: %v", path, err)
	}
	return func() error {
		err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, original, nil)
		runtime.KeepAlive(sd) // original points into sd
		return err
	}
}
