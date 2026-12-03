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

	// Re-running over an existing world-readable file must tighten it too.
	for _, f := range []string{"config/config.yml", "config/privateConfig.yml"} {
		if err := os.Chmod(f, 0o644); err != nil {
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
		if perm := info.Mode().Perm(); perm&0o077 != 0 {
			t.Errorf("after re-run %s mode = %o, want no group/other access", f, perm)
		}
	}
}
