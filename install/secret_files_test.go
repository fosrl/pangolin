//go:build !windows

package main

import (
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// The generated files that hold secrets are owner-only whatever the umask, and
// the other files still follow the umask, so a stricter umask never ends up
// with world-readable files.
func TestCreateConfigFilesSecretFileModes(t *testing.T) {
	secret := map[string]bool{
		"config/config.yml":                 true,
		"config/privateConfig.yml":          true,
		"config/traefik/traefik_config.yml": true,
		"config/traefik/dynamic_config.yml": true,
	}
	cfg := Config{
		DashboardDomain:    "pangolin.example.com",
		BaseDomain:         "example.com",
		LetsEncryptEmail:   "admin@example.com",
		InstallGerbil:      true,
		Secret:             "server-secret",
		TraefikConfigToken: "config-token",
		IsRedis:            true,
		IsRedisPass:        "redis-pass",
	}

	for _, umask := range []int{0o022, 0o077} {
		t.Run(fmt.Sprintf("umask %03o", umask), func(t *testing.T) {
			t.Chdir(t.TempDir())
			old := syscall.Umask(umask)
			defer syscall.Umask(old)

			if err := createConfigFiles(cfg); err != nil {
				t.Fatal(err)
			}

			found := 0
			err := filepath.WalkDir("config", func(path string, d fs.DirEntry, err error) error {
				if err != nil || d.IsDir() {
					return err
				}
				info, err := d.Info()
				if err != nil {
					return err
				}
				want := os.FileMode(0o666 &^ umask)
				if secret[path] {
					want = 0o600
					found++
				}
				if got := info.Mode().Perm(); got != want {
					t.Errorf("%s mode = %04o, want %04o", path, got, want)
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			if found != len(secret) {
				t.Errorf("created %d of the %d secret files", found, len(secret))
			}
		})
	}
}

// The CrowdSec install archives config/ (config files, database, keys and
// certificates) before changing it. A new archive is owner-only; one that
// already exists keeps the mode its admin gave it.
func TestBackupConfigArchiveIsOwnerOnly(t *testing.T) {
	t.Chdir(t.TempDir())
	if err := os.MkdirAll("config/db", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile("config/config.yml", []byte("server:\n    secret: \"x\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	for _, run := range []struct {
		name string
		want os.FileMode
	}{{"new archive", 0o600}, {"existing archive set to 0640 by the admin", 0o640}} {
		if err := backupConfig(); err != nil {
			t.Fatalf("%s: %v", run.name, err)
		}
		info, err := os.Stat("config.tar.gz")
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm != run.want {
			t.Errorf("%s: config.tar.gz mode = %04o, want %04o", run.name, perm, run.want)
		}
		list, err := exec.Command("tar", "-tzf", "config.tar.gz").Output()
		if err != nil {
			t.Fatalf("%s: reading the archive: %v", run.name, err)
		}
		if !strings.Contains(string(list), "config/config.yml") {
			t.Errorf("%s: archive lists %q, want config/config.yml", run.name, list)
		}
		if err := os.Chmod("config.tar.gz", 0o640); err != nil {
			t.Fatal(err)
		}
	}
}
