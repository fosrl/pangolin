package main

import "os"

// ensurePrivateConfigDir creates the config root when needed and removes
// group/other access. MkdirAll does not tighten an existing directory, so
// chmod is needed when the installer is rerun.
func ensurePrivateConfigDir(path string) error {
	if err := os.MkdirAll(path, 0o700); err != nil {
		return err
	}
	return os.Chmod(path, 0o700)
}
