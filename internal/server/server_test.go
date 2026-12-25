package server

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/rom/hoodlum-fighter/internal/config"
	"github.com/rom/hoodlum-fighter/internal/scores"
)

func newTestServer(t *testing.T, mod func(*config.Config)) (*Server, http.Handler) {
	t.Helper()
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	if mod != nil {
		mod(cfg)
	}
	store, err := scores.Open(filepath.Join(cfg.DataDir, "scores.json"), cfg.Game.ScoresPerTable, config.Difficulties)
	if err != nil {
		t.Fatal(err)
	}
	web := fstest.MapFS{
		"index.html":           {Data: []byte("<!doctype html><title>t</title>"), ModTime: time.Unix(1700000000, 0)},
		"manifest.webmanifest": {Data: []byte("{}")},
		"js/main.js":           {Data: []byte("export {}")},
		"js/big.js":            {Data: []byte(strings.Repeat("export const answer = 42; // a compressible line\n", 200))},
		"icons/icon.png":       {Data: bytes.Repeat([]byte{0x89, 'P', 'N', 'G'}, 600)},
		".hidden":              {Data: []byte("secret")},
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	s, err := New(cfg, web, store, []byte("0123456789abcdef0123456789abcdef"), log)
	if err != nil {
		t.Fatal(err)
	}
	return s, s.Handler()
}

type resp struct {
	code int
	hdr  http.Header
	body string
}

func do(h http.Handler, method, target, body string, hdr map[string]string) resp {
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	r := httptest.NewRequest(method, target, rd)
	r.RemoteAddr = "192.0.2.10:5555"
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return resp{w.Code, w.Header(), w.Body.String()}
}

func runToken(t *testing.T, h http.Handler, difficulty string, level int) string {
	t.Helper()
	b, _ := json.Marshal(map[string]any{"difficulty": difficulty, "level": level})
	r := do(h, "POST", "/api/run", string(b), nil)
	if r.code != 200 {
		t.Fatalf("run: %d %s", r.code, r.body)
	}
	var out struct{ Token string }
	if err := json.Unmarshal([]byte(r.body), &out); err != nil || out.Token == "" {
		t.Fatalf("run token: %v %q", err, r.body)
	}
	return out.Token
}

func submit(h http.Handler, tok, name string, score int, difficulty string) resp {
	b, _ := json.Marshal(map[string]any{"token": tok, "name": name, "score": score, "level": 1,
		"fighter": "rico", "maxCombo": 7, "difficulty": difficulty})
	return do(h, "POST", "/api/scores", string(b), nil)
}

func TestSecurityHeaders(t *testing.T) {
	_, h := newTestServer(t, nil)
	r := do(h, "GET", "/", "", nil)
	if r.code != 200 || !strings.Contains(r.body, "<title>") {
		t.Fatalf("index: %d %q", r.code, r.body)
	}
	for _, k := range []string{"Content-Security-Policy", "X-Content-Type-Options", "Referrer-Policy",
		"Permissions-Policy", "Cross-Origin-Opener-Policy", "X-Frame-Options", "ETag"} {
		if r.hdr.Get(k) == "" {
			t.Errorf("missing header %s", k)
		}
	}
	csp := r.hdr.Get("Content-Security-Policy")
	for _, want := range []string{"script-src 'self'", "object-src 'none'", "frame-ancestors 'self'"} {
		if !strings.Contains(csp, want) {
			t.Errorf("CSP %q lacks %q", csp, want)
		}
	}
	if r.hdr.Get("Strict-Transport-Security") != "" {
		t.Error("HSTS must not be sent over plain HTTP")
	}
	// Revalidation with the ETag.
	r2 := do(h, "GET", "/", "", map[string]string{"If-None-Match": r.hdr.Get("ETag")})
	if r2.code != http.StatusNotModified {
		t.Errorf("If-None-Match: got %d", r2.code)
	}
}

func TestStatic(t *testing.T) {
	_, h := newTestServer(t, nil)
	if r := do(h, "GET", "/.hidden", "", nil); r.code != 404 {
		t.Errorf("dotfile served: %d", r.code)
	}
	if r := do(h, "GET", "/../../etc/passwd", "", nil); r.code != 404 && !(r.code == 301 && r.hdr.Get("Location") == "/etc/passwd") {
		t.Errorf("traversal: %d", r.code)
	}
	if r := do(h, "GET", "/etc/passwd", "", nil); r.code != 404 {
		t.Errorf("outside file: %d", r.code)
	}
	if r := do(h, "GET", "/manifest.webmanifest", "", nil); r.hdr.Get("Content-Type") != "application/manifest+json" {
		t.Errorf("manifest type %q", r.hdr.Get("Content-Type"))
	}
	if r := do(h, "DELETE", "/", "", nil); r.code != http.StatusMethodNotAllowed {
		t.Errorf("DELETE: %d", r.code)
	}
	if r := do(h, "GET", "/api/nope", "", nil); r.code != 404 {
		t.Errorf("unknown api: %d", r.code)
	}
}

func TestHealthAndConfig(t *testing.T) {
	_, h := newTestServer(t, nil)
	if r := do(h, "GET", "/healthz", "", nil); r.code != 200 {
		t.Fatalf("healthz %d", r.code)
	}
	r := do(h, "GET", "/api/config", "", nil)
	if r.code != 200 {
		t.Fatalf("config %d", r.code)
	}
	var c map[string]any
	if err := json.Unmarshal([]byte(r.body), &c); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(r.body, "scoreSecret") || strings.Contains(r.body, "0123456789abcdef") {
		t.Error("config leaks the secret")
	}
}

func TestRunValidation(t *testing.T) {
	_, h := newTestServer(t, func(c *config.Config) { c.Game.AllowLevelSelect = false })
	cases := []string{
		`{"difficulty":"bogus","level":1}`,
		`{"difficulty":"normal","level":0}`,
		`{"difficulty":"normal","level":5}`, // level select disabled
		`{"difficulty":"normal","level":1,"extra":true}`,
		`{"difficulty":"normal","level":1}{}`,
		`not json`,
	}
	for _, c := range cases {
		if r := do(h, "POST", "/api/run", c, nil); r.code != 400 {
			t.Errorf("%s: got %d", c, r.code)
		}
	}
	r := do(h, "POST", "/api/run", `{"difficulty":"normal","level":1}`, map[string]string{"Content-Type": "text/plain"})
	if r.code != http.StatusUnsupportedMediaType {
		t.Errorf("content type: %d", r.code)
	}
	r = do(h, "POST", "/api/run", `{"difficulty":"normal","level":1}`, map[string]string{"Origin": "https://evil.example"})
	if r.code != http.StatusForbidden {
		t.Errorf("cross origin: %d", r.code)
	}
	r = do(h, "POST", "/api/run", `{"difficulty":"normal","level":1}`, map[string]string{"Origin": "http://example.com"})
	if r.code != 200 {
		t.Errorf("same origin: %d %s", r.code, r.body)
	}
	big := `{"difficulty":"` + strings.Repeat("x", 20<<10) + `","level":1}`
	if r := do(h, "POST", "/api/run", big, nil); r.code != http.StatusRequestEntityTooLarge {
		t.Errorf("big body: %d", r.code)
	}
}

func TestSubmitFlow(t *testing.T) {
	_, h := newTestServer(t, nil)
	tok := runToken(t, h, "hard", 1)

	r := submit(h, tok, "  Kapitän <b>Ö</b>  ", 4000, "hard")
	if r.code != 200 {
		t.Fatalf("submit: %d %s", r.code, r.body)
	}
	var out submitResponse
	if err := json.Unmarshal([]byte(r.body), &out); err != nil {
		t.Fatal(err)
	}
	if !out.Qualified || out.Rank != 1 || len(out.Entries) != 1 {
		t.Fatalf("unexpected result %+v", out)
	}
	if n := out.Entries[0].Name; strings.ContainsAny(n, "<>") || !strings.Contains(n, "Kapitän") {
		t.Errorf("name not cleaned: %q", n)
	}

	// Replay is refused.
	if r := submit(h, tok, "again", 4000, "hard"); r.code != http.StatusConflict {
		t.Errorf("replay: %d", r.code)
	}

	// The arcade launcher reads the combined list.
	r = do(h, "GET", "/api/scores?difficulty=all", "", nil)
	var all scoresResponse
	if err := json.Unmarshal([]byte(r.body), &all); err != nil || len(all.Entries) != 1 || all.Entries[0].Difficulty != "hard" {
		t.Errorf("all scores: %v %s", err, r.body)
	}
	if r := do(h, "GET", "/api/scores?difficulty=normal", "", nil); !strings.Contains(r.body, `"entries":[]`) {
		t.Errorf("empty table should be [] not null: %s", r.body)
	}
	if r := do(h, "GET", "/api/scores?difficulty=x", "", nil); r.code != 400 {
		t.Errorf("bad difficulty: %d", r.code)
	}
}

func TestSubmitRejects(t *testing.T) {
	_, h := newTestServer(t, func(c *config.Config) { c.Limits.ScoresPerMinute = 100 })
	tok := runToken(t, h, "normal", 1)

	// Tampered token.
	bad := []byte(tok)
	bad[3] ^= 1
	if r := submit(h, string(bad), "x", 10, "normal"); r.code != http.StatusForbidden {
		t.Errorf("tampered: %d", r.code)
	}
	// Difficulty mismatch.
	if r := submit(h, tok, "x", 10, "easy"); r.code != 400 {
		t.Errorf("difficulty mismatch: %d", r.code)
	}
	// A score far beyond what the play time allows.
	if r := submit(h, tok, "x", 9_000_000, "normal"); r.code != http.StatusUnprocessableEntity {
		t.Errorf("implausible: %d", r.code)
	}
	// Empty name.
	if r := submit(h, tok, "   ", 10, "normal"); r.code != 400 {
		t.Errorf("empty name: %d", r.code)
	}
	// The token is still good after rejected attempts.
	if r := submit(h, tok, "ok", 10, "normal"); r.code != 200 {
		t.Errorf("valid after rejects: %d %s", r.code, r.body)
	}
}

func TestTokenExpiry(t *testing.T) {
	ti := newTokenIssuer([]byte("k"), 12*time.Hour)
	now := time.Now()
	ti.now = func() time.Time { return now }
	tok, err := ti.Issue(2, 1)
	if err != nil {
		t.Fatal(err)
	}
	info, err := ti.Parse(tok)
	if err != nil || info.difficulty != 2 || info.level != 1 {
		t.Fatalf("parse: %v %+v", err, info)
	}
	now = now.Add(12*time.Hour + time.Second)
	if _, err := ti.Parse(tok); err != errExpiredToken {
		t.Errorf("expired token accepted: %v", err)
	}
	if _, err := newTokenIssuer([]byte("other"), 12*time.Hour).Parse(tok); err != errBadToken {
		t.Errorf("foreign key accepted: %v", err)
	}
}

func TestRateLimits(t *testing.T) {
	_, h := newTestServer(t, func(c *config.Config) {
		c.Limits.RequestsPerMinute = 5
		c.Limits.ScoresPerMinute = 1
	})
	got429 := false
	for i := 0; i < 20; i++ {
		if r := do(h, "GET", "/api/config", "", nil); r.code == http.StatusTooManyRequests {
			got429 = r.hdr.Get("Retry-After") != ""
			break
		}
	}
	if !got429 {
		t.Error("request limit never triggered")
	}
	// Health checks are never limited.
	if r := do(h, "GET", "/healthz", "", nil); r.code != 200 {
		t.Errorf("healthz limited: %d", r.code)
	}
}

func TestScoreRateLimit(t *testing.T) {
	_, h := newTestServer(t, func(c *config.Config) { c.Limits.ScoresPerMinute = 2 })
	codes := map[int]int{}
	for i := 0; i < 6; i++ {
		codes[submit(h, "x", "n", 1, "normal").code]++
	}
	if codes[http.StatusTooManyRequests] == 0 {
		t.Errorf("score limit never triggered: %v", codes)
	}
}

func TestClientIP(t *testing.T) {
	s, _ := newTestServer(t, func(c *config.Config) { c.TrustProxyHeaders = true })
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "127.0.0.1:1"
	r.Header.Set("X-Forwarded-For", "198.51.100.7, 203.0.113.9")
	if ip := s.clientIP(r); ip != "203.0.113.9" {
		t.Errorf("trusted proxy: %s", ip)
	}
	r.RemoteAddr = "192.0.2.1:1" // not a trusted proxy: header ignored
	if ip := s.clientIP(r); ip != "192.0.2.1" {
		t.Errorf("untrusted proxy: %s", ip)
	}
}

func TestRedirectAndAcme(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, ".well-known", "acme-challenge")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "tok123"), []byte("tok123.key"), 0o644); err != nil {
		t.Fatal(err)
	}
	s, _ := newTestServer(t, func(c *config.Config) {
		c.Port = 8443
		c.TLS.AcmeWebroot = root
	})
	h := s.RedirectHandler()

	r := do(h, "GET", "http://game.example/scores?x=1", "", nil)
	if r.code != http.StatusMovedPermanently || r.hdr.Get("Location") != "https://game.example:8443/scores?x=1" {
		t.Errorf("redirect: %d %q", r.code, r.hdr.Get("Location"))
	}
	r = do(h, "GET", "http://game.example/.well-known/acme-challenge/tok123", "", nil)
	if r.code != 200 || r.body != "tok123.key" {
		t.Errorf("acme: %d %q", r.code, r.body)
	}
	r = do(h, "GET", "http://game.example/.well-known/acme-challenge/..%2f..%2fetc", "", nil)
	if r.code != 404 {
		t.Errorf("acme traversal: %d", r.code)
	}
	req := httptest.NewRequest("GET", "/", nil)
	req.Host = "evil host"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 400 {
		t.Errorf("bad host: %d", w.Code)
	}
}

func TestCleanName(t *testing.T) {
	cases := map[string]string{
		"Åsa":             "Åsa",
		"  a   b ":        "a b",
		"x‮y":             "xy",
		"Grönwall-Öberg!": "Grönwall-Öberg",
	}
	for in, want := range cases {
		got, ok := cleanName(in, 14)
		if !ok || !strings.HasPrefix(want, got) && got != want {
			t.Errorf("cleanName(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
	if got, _ := cleanName(strings.Repeat("é", 40), 14); len([]rune(got)) != 14 {
		t.Errorf("length limit: %q", got)
	}
}

func TestLoadOrCreateSecret(t *testing.T) {
	p := filepath.Join(t.TempDir(), "secret.key")
	a, err := LoadOrCreateSecret("", p)
	if err != nil || len(a) < 32 {
		t.Fatalf("create: %v %d", err, len(a))
	}
	b, err := LoadOrCreateSecret("", p)
	if err != nil || string(a) != string(b) {
		t.Fatalf("reload differs: %v", err)
	}
	if st, _ := os.Stat(p); st.Mode().Perm() != 0o600 {
		t.Errorf("mode %v", st.Mode().Perm())
	}
}

// Text files are sent gzip-compressed to clients that accept it, with their
// own ETag, and unchanged to the others.
func TestStaticGzip(t *testing.T) {
	_, h := newTestServer(t, nil)
	plain := do(h, "GET", "/js/big.js", "", nil)
	if plain.code != 200 || plain.hdr.Get("Content-Encoding") != "" || !strings.Contains(plain.hdr.Get("Vary"), "Accept-Encoding") {
		t.Fatalf("plain: %d %v", plain.code, plain.hdr)
	}
	gz := do(h, "GET", "/js/big.js", "", map[string]string{"Accept-Encoding": "br, gzip;q=0.8"})
	if gz.code != 200 || gz.hdr.Get("Content-Encoding") != "gzip" || !strings.HasPrefix(gz.hdr.Get("Content-Type"), "text/javascript") {
		t.Fatalf("gzip: %d %v", gz.code, gz.hdr)
	}
	if gz.hdr.Get("ETag") == plain.hdr.Get("ETag") {
		t.Error("gzip and identity responses share an ETag")
	}
	zr, err := gzip.NewReader(strings.NewReader(gz.body))
	if err != nil {
		t.Fatal(err)
	}
	b, err := io.ReadAll(zr)
	if err != nil || string(b) != plain.body {
		t.Fatalf("gzip body differs (%v)", err)
	}
	if len(gz.body)*3 > len(plain.body) {
		t.Errorf("poor compression: %d of %d bytes", len(gz.body), len(plain.body))
	}
	if r := do(h, "GET", "/js/big.js", "", map[string]string{"Accept-Encoding": "gzip;q=0"}); r.hdr.Get("Content-Encoding") != "" {
		t.Error("gzip sent despite q=0")
	}
	if r := do(h, "GET", "/js/big.js", "", map[string]string{"Accept-Encoding": "gzip", "If-None-Match": gz.hdr.Get("ETag")}); r.code != http.StatusNotModified {
		t.Errorf("gzip revalidation: %d", r.code)
	}
	if r := do(h, "GET", "/icons/icon.png", "", map[string]string{"Accept-Encoding": "gzip"}); r.hdr.Get("Content-Encoding") != "" {
		t.Error("PNG compressed")
	}
}
