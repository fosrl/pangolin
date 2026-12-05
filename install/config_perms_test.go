package main

import (
	"os"
	"testing"
)

// config/config.yml holds server.secret and any SMTP/Postgres credentials, so
// the installer must not leave it readable by other local users.
func TestCreateConfigFilesProtectsConfigYml(t *testing.T) {
	t.Chdir(t.TempDir())

	cfg := Config{
		DashboardDomain:  "pangolin.example.com",
		BaseDomain:       "example.com",
		IsRedis:          true,
		IsRedisPass:      "secret",
		LetsEncryptEmail: "admin@example.com",
	}
	if err := createConfigFiles(cfg); err != nil {
		t.Fatal(err)
	}

	for _, f := range []string{"config/config.yml", "config/privateConfig.yml"} {
		info, err := os.Stat(f)
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm&0o077 != 0 {
			t.Errorf("%s mode = %o, want no group/other access", f, perm)
		}
	}
	dirInfo, err := os.Stat("config")
	if err != nil {
		t.Fatal(err)
	}
	if perm := dirInfo.Mode().Perm(); perm&0o077 != 0 {
		t.Errorf("config directory mode = %o, want no group/other access", perm)
	}

	// Re-running leaves the mode an admin gave an existing file alone, but
	// tightens a world-readable config directory.
	if err := os.Chmod("config", 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"config/config.yml", "config/privateConfig.yml"} {
		if err := os.Chmod(f, 0o640); err != nil {
			t.Fatal(err)
		}
	}
	if err := createConfigFiles(cfg); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"config/config.yml", "config/privateConfig.yml"} {
		info, err := os.Stat(f)
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm != 0o640 {
			t.Errorf("after re-run %s mode = %o, want the admin's 640", f, perm)
		}
	}
	dirInfo, err = os.Stat("config")
	if err != nil {
		t.Fatal(err)
	}
	if perm := dirInfo.Mode().Perm(); perm&0o077 != 0 {
		t.Errorf("after re-run config directory mode = %o, want no group/other access", perm)
	}
}
