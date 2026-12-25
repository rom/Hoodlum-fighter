package config

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func noEnv(string) (string, bool) { return "", false }

func TestDefaultsValid(t *testing.T) {
	if err := Default().Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestPrecedence(t *testing.T) {
	dir := t.TempDir()
	f := filepath.Join(dir, "c.json")
	os.WriteFile(f, []byte(`{"port": 9000, "game": {"title": "From file", "scoresPerTable": 5}, "limits": {"readTimeout": "3s"}}`), 0o600)
	env := map[string]string{"HOODLUM_PORT": "9100", "HOODLUM_DIFFICULTY": "hard"}
	lookup := func(k string) (string, bool) { v, ok := env[k]; return v, ok }

	cfg, _, err := Load([]string{"-config", f, "-scores-per-table", "7"}, lookup, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != 9100 {
		t.Errorf("env must override file: port %d", cfg.Port)
	}
	if cfg.Game.Title != "From file" || cfg.Game.DefaultDifficulty != "hard" || cfg.Game.ScoresPerTable != 7 {
		t.Errorf("unexpected game config %+v", cfg.Game)
	}
	if cfg.Limits.ReadTimeout.Duration != 3*time.Second {
		t.Errorf("readTimeout %v", cfg.Limits.ReadTimeout)
	}
	cfg, _, err = Load([]string{"-config=" + f, "-port", "1234"}, lookup, io.Discard)
	if err != nil || cfg.Port != 1234 {
		t.Fatalf("flag must override env: %v %v", cfg, err)
	}
}

func TestUnknownKey(t *testing.T) {
	f := filepath.Join(t.TempDir(), "c.json")
	os.WriteFile(f, []byte(`{"prot": 1}`), 0o600)
	if _, _, err := Load([]string{"-config", f}, noEnv, io.Discard); err == nil || !strings.Contains(err.Error(), "prot") {
		t.Fatalf("want unknown field error, got %v", err)
	}
}

func TestValidate(t *testing.T) {
	c := Default()
	c.Port = 70000
	c.Game.DefaultDifficulty = "nightmare"
	c.TLS.Cert = "x"
	c.FrameAncestors = []string{"https://ok.example", "bad; script-src *"}
	err := c.Validate()
	if err == nil {
		t.Fatal("expected errors")
	}
	for _, want := range []string{"port", "defaultDifficulty", "cert and key", "frameAncestors"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("missing %q in %v", want, err)
		}
	}
}

func TestArcadeLauncherArgs(t *testing.T) {
	// The arcade launcher starts the game like this.
	cfg, _, err := Load([]string{"-listen", "127.0.0.1", "-port", "19107", "-data-dir", "/tmp/x", "-trust-proxy-headers=true"}, noEnv, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	if cfg.Addr() != "127.0.0.1:19107" || !cfg.TrustProxyHeaders || cfg.DataDir != "/tmp/x" {
		t.Fatalf("%+v", cfg)
	}
}

func TestShippedConfig(t *testing.T) {
	cfg, _, err := Load([]string{"-config", "../../configs/hoodlum-fighter.json"}, noEnv, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	if cfg.Port != 8095 || cfg.Game.RunTokenTTL.Duration != 168*time.Hour || cfg.Game.RoundsToWin != 2 {
		t.Fatalf("unexpected %+v", cfg.Game)
	}
}

func TestGameOptionValidation(t *testing.T) {
	c := Default()
	c.Game.RoundsToWin = 4
	c.Game.RoundTime = 5
	c.Game.Theme = "plaid"
	c.Game.Continues = -2
	c.Game.Graphics = "4d"
	err := c.Validate()
	for _, want := range []string{"roundsToWin", "roundTime", "theme", "continues", "graphics"} {
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("missing %q in %v", want, err)
		}
	}
}
