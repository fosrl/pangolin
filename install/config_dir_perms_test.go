package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestEnsurePrivateConfigDir(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "config")
	if err := ensurePrivateConfigDir(path); err != nil {
		t.Fatal(err)
	}

	assertNoGroupOrOtherAccess(t, path)

	if err := os.Chmod(path, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := ensurePrivateConfigDir(path); err != nil {
		t.Fatal(err)
	}
	assertNoGroupOrOtherAccess(t, path)
}

func assertNoGroupOrOtherAccess(t *testing.T, path string) {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if perm := info.Mode().Perm(); perm&0o077 != 0 {
		t.Fatalf("%s mode = %o, want no group/other access", path, perm)
	}
}
