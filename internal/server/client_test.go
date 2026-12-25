package server

import (
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/rom/hoodlum-fighter/internal/config"
	"github.com/rom/hoodlum-fighter/web"
)

func readClient(t *testing.T, name string) string {
	t.Helper()
	b, err := fs.ReadFile(web.FS(), name)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// The server and the browser client must agree on levels, difficulties,
// themes and the roster.
func TestClientServerAgree(t *testing.T) {
	for file, re := range map[string]string{
		"js/campaign.js": `export const LEVELS = (\d+);`,
		"js/stages.js":   `export const LEVEL_COUNT = (\d+);`,
	} {
		m := regexp.MustCompile(re).FindStringSubmatch(readClient(t, file))
		if m == nil {
			t.Fatalf("%s: level count not found", file)
		}
		if n, _ := strconv.Atoi(m[1]); n != config.LevelCount {
			t.Errorf("%s has %d levels, server %d", file, n, config.LevelCount)
		}
	}
	settings := readClient(t, "js/settings.js")
	for _, d := range config.Difficulties {
		if !strings.Contains(settings, "id: '"+d+"'") {
			t.Errorf("difficulty %q missing in settings.js", d)
		}
	}
	for _, th := range config.Themes {
		if !strings.Contains(settings, "  "+th+": {") {
			t.Errorf("theme %q missing in settings.js", th)
		}
	}
	for _, g := range config.GraphicsModes {
		if !strings.Contains(settings, "'"+g+"'") {
			t.Errorf("graphics mode %q missing in settings.js", g)
		}
	}
	ids := regexp.MustCompile(`(?m)^    id: '([a-z]+)'`).FindAllStringSubmatch(readClient(t, "js/fighters.js"), -1)
	var got []string
	for _, m := range ids {
		got = append(got, m[1])
	}
	if strings.Join(got, ",") != strings.Join(Fighters, ",") {
		t.Errorf("roster mismatch:\nclient %v\nserver %v", got, Fighters)
	}
}

// Every file the page references is embedded.
func TestClientFilesEmbedded(t *testing.T) {
	idx := readClient(t, "index.html")
	for _, m := range regexp.MustCompile(`(?:src|href)="([^"#:]+)"`).FindAllStringSubmatch(idx, -1) {
		if _, err := fs.Stat(web.FS(), m[1]); err != nil {
			t.Errorf("index.html references missing %s", m[1])
		}
	}
	// static and dynamic imports, including the vendored three.js bundle
	imp := regexp.MustCompile(`(?:from |import\()'\./([a-z0-9/._-]+\.js)'`)
	seen := 0
	err := fs.WalkDir(web.FS(), "js", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(name, ".js") {
			return err
		}
		seen++
		src := readClient(t, name)
		for _, m := range imp.FindAllStringSubmatch(src, -1) {
			if _, err := fs.Stat(web.FS(), path.Join(path.Dir(name), m[1])); err != nil {
				t.Errorf("%s imports missing %s", name, m[1])
			}
		}
		// the CSP forbids eval and inline handlers
		for _, bad := range []string{"eval(", "new Function(", "innerHTML"} {
			if strings.Contains(src, bad) {
				t.Errorf("%s uses %s", name, bad)
			}
		}
		return nil
	})
	if err != nil || seen < 15 {
		t.Fatalf("walking js: %v (%d files)", err, seen)
	}
	if _, err := fs.Stat(web.FS(), "js/vendor/three.min.js"); err != nil {
		t.Errorf("three.js bundle missing: %v", err)
	}
}

func TestSubmitStatistics(t *testing.T) {
	_, h := newTestServer(t, nil)
	tok := runToken(t, h, "normal", 1)
	for _, body := range []string{
		`{"token":"` + tok + `","name":"x","score":10,"level":1,"fighter":"nobody","maxCombo":1,"difficulty":"normal"}`,
		`{"token":"` + tok + `","name":"x","score":10,"level":1,"fighter":"rico","maxCombo":5000,"difficulty":"normal"}`,
		`{"token":"` + tok + `","name":"x","score":10,"level":3,"fighter":"rico","maxCombo":1,"cleared":true,"difficulty":"normal"}`,
		`{"token":"` + tok + `","name":"x","score":10,"level":41,"fighter":"rico","maxCombo":1,"difficulty":"normal"}`,
	} {
		if r := do(h, "POST", "/api/scores", body, nil); r.code != http.StatusBadRequest {
			t.Errorf("%s: got %d %s", body, r.code, r.body)
		}
	}
	ok := `{"token":"` + tok + `","name":"Champ","score":10,"level":40,"fighter":"kain","maxCombo":12,"cleared":true,"difficulty":"normal"}`
	r := do(h, "POST", "/api/scores", ok, nil)
	if r.code != 200 || !strings.Contains(r.body, `"fighter":"kain"`) || !strings.Contains(r.body, `"cleared":true`) {
		t.Fatalf("valid submit: %d %s", r.code, r.body)
	}
	// the launcher reads the overall table
	r = do(h, "GET", "/api/scores?difficulty=all", "", nil)
	if r.code != 200 || !strings.Contains(r.body, `"entries":[{"name":"Champ"`) {
		t.Fatalf("all scores: %d %s", r.code, r.body)
	}
}
