package main

import (
	"os"
	"path"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// Gerbil's directory holds its WireGuard private key. No other container may
// mount it or a directory around it (Pangolin mounts all of config/), and
// Gerbil must not see the other services' files, so its bind mount must not
// overlap any other service's. The installer creates it owner-only.
func TestGerbilVolumeIsPrivate(t *testing.T) {
	t.Chdir(t.TempDir())

	cfg := Config{
		DashboardDomain:  "pangolin.example.com",
		BaseDomain:       "example.com",
		LetsEncryptEmail: "admin@example.com",
		InstallGerbil:    true,
		PangolinVersion:  "1.28.0",
		GerbilVersion:    "1.6.0",
		BadgerVersion:    "v1.8.0",
		IsPostgreSQL:     true,
		IsPostgreSQLPass: "postgres-pass",
		IsRedis:          true,
		IsRedisPass:      "redis-pass",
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

	type mount struct{ service, volume, source string }
	var gerbil, others []mount
	for name, service := range compose.Services {
		for _, volume := range service.Volumes {
			source, _, _ := strings.Cut(volume, ":")
			m := mount{name, volume, path.Clean(source)}
			if name == "gerbil" {
				gerbil = append(gerbil, m)
			} else {
				others = append(others, m)
			}
		}
	}
	if len(gerbil) == 0 {
		t.Fatal("the generated docker-compose.yml has no gerbil volume")
	}

	for _, g := range gerbil {
		for _, o := range others {
			if g.source == o.source ||
				strings.HasPrefix(g.source, o.source+"/") ||
				strings.HasPrefix(o.source, g.source+"/") {
				t.Errorf("%s mounts %s, which overlaps gerbil's %s", o.service, o.volume, g.volume)
			}
		}
		info, err := os.Stat(g.source)
		if err != nil {
			t.Errorf("gerbil volume %s: %v", g.volume, err)
			continue
		}
		if !info.IsDir() || info.Mode().Perm()&0o077 != 0 {
			t.Errorf("gerbil volume source %s: mode %v, want a directory without group/other access", g.source, info.Mode())
		}
	}
}
