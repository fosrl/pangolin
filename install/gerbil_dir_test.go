package main

import (
	"os"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// Gerbil's volume in the generated docker-compose.yml must point at a
// directory the installer created, and that directory holds Gerbil's private
// key, so other local users must not be able to enter it.
func TestGerbilVolumeIsCreatedOwnerOnly(t *testing.T) {
	t.Chdir(t.TempDir())

	cfg := Config{
		DashboardDomain:  "pangolin.example.com",
		BaseDomain:       "example.com",
		LetsEncryptEmail: "admin@example.com",
		InstallGerbil:    true,
		PangolinVersion:  "1.28.0",
		GerbilVersion:    "1.6.0",
		BadgerVersion:    "v1.8.0",
	}
	if err := createConfigFiles(cfg); err != nil {
		t.Fatal(err)
	}

	data, err := os.ReadFile("config/docker-compose.yml")
	if err != nil {
		t.Fatal(err)
	}
	var compose struct {
		Services map[string]struct {
			Volumes []string `yaml:"volumes"`
		} `yaml:"services"`
	}
	if err := yaml.Unmarshal(data, &compose); err != nil {
		t.Fatal(err)
	}
	volumes := compose.Services["gerbil"].Volumes
	if len(volumes) == 0 {
		t.Fatal("the generated docker-compose.yml has no gerbil volume")
	}

	for _, volume := range volumes {
		source, _, _ := strings.Cut(volume, ":")
		if source == "./config" || source == "./config/" {
			t.Errorf("gerbil mounts all of config/: %s", volume)
			continue
		}
		info, err := os.Stat(source)
		if err != nil {
			t.Errorf("gerbil volume %s: %v", volume, err)
			continue
		}
		if !info.IsDir() || info.Mode().Perm()&0o077 != 0 {
			t.Errorf("gerbil volume source %s: mode %v, want a directory without group/other access", source, info.Mode())
		}
	}
}
