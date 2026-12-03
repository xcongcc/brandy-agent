package permtest

import (
	"runtime"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	readAccess = windows.FILE_READ_DATA
	// On a directory these rights are FILE_ADD_FILE and
	// FILE_ADD_SUBDIRECTORY.
	writeAccess = windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA
)

// deny adds an entry that denies access to the current user in front of
// path's access control list. A deny entry applies to administrators too.
// The owner keeps the right to read and change the list, which the restore
// needs. Go opens files for reading with FILE_FLAG_BACKUP_SEMANTICS, so an
// enabled backup privilege, as on an elevated CI runner, would read past the
// list; deny turns that privilege off in the process token until the restore
// (P-101).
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
	restoreBackup := disableBackupPrivilege(t)
	if err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, acl, nil); err != nil {
		_ = restoreBackup()
		t.Fatalf("permtest: deny access to %s: %v", path, err)
	}
	return func() error {
		err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, original, nil)
		runtime.KeepAlive(sd) // original points into sd
		if backupErr := restoreBackup(); err == nil {
			err = backupErr
		}
		return err
	}
}

// disableBackupPrivilege turns SeBackupPrivilege off in the process token
// and returns a function that turns it back on if it was enabled. A token
// without the privilege is left alone.
func disableBackupPrivilege(t testing.TB) func() error {
	t.Helper()
	var luid windows.LUID
	name, err := windows.UTF16PtrFromString("SeBackupPrivilege")
	if err != nil {
		t.Fatal(err)
	}
	if err := windows.LookupPrivilegeValue(nil, name, &luid); err != nil {
		t.Fatalf("permtest: look up the backup privilege: %v", err)
	}
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_ADJUST_PRIVILEGES|windows.TOKEN_QUERY, &token); err != nil {
		t.Fatalf("permtest: open the process token: %v", err)
	}
	set := func(attributes uint32) (previous windows.Tokenprivileges, err error) {
		state := windows.Tokenprivileges{PrivilegeCount: 1}
		state.Privileges[0] = windows.LUIDAndAttributes{Luid: luid, Attributes: attributes}
		var size uint32
		err = windows.AdjustTokenPrivileges(token, false, &state, uint32(unsafe.Sizeof(previous)), &previous, &size)
		return previous, err
	}
	previous, err := set(0)
	if err != nil {
		token.Close()
		t.Fatalf("permtest: disable the backup privilege: %v", err)
	}
	wasEnabled := previous.PrivilegeCount == 1 && previous.Privileges[0].Attributes&windows.SE_PRIVILEGE_ENABLED != 0
	return func() error {
		defer token.Close()
		if !wasEnabled {
			return nil
		}
		_, err := set(windows.SE_PRIVILEGE_ENABLED)
		return err
	}
}
