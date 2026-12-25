// Package config loads the server configuration.
//
// Sources, from lowest to highest precedence:
//
//  1. built-in defaults (Default),
//  2. a JSON file (-config FILE or HOODLUM_CONFIG), unknown keys are errors,
//  3. environment variables HOODLUM_<FLAG_NAME> (dashes become underscores),
//  4. command line flags.
//
// Every flag can therefore also be set in the environment, for example
// -tls-redirect-port as HOODLUM_TLS_REDIRECT_PORT.
package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Difficulties are the game's difficulty ids, from easiest to hardest.
var Difficulties = []string{"supereasy", "easy", "normal", "hard", "superhard", "insane"}

// LevelCount is the number of levels of the arcade campaign (checked by a
// test against web/js/campaign.js and web/js/stages.js).
const LevelCount = 40

// Themes are the colour themes of the client (web/js/settings.js).
var Themes = []string{"neon", "classic", "sunset", "toxic", "ice", "blood", "mono"}

// GraphicsModes are the ways the client can draw the fighters: 3D models
// (WebGL, with an automatic fallback to 2D) or the classic 2D drawings.
var GraphicsModes = []string{"3d", "2d"}

// Config is the complete server configuration.
type Config struct {
	Listen            string   `json:"listen"`
	Port              int      `json:"port"`
	DataDir           string   `json:"dataDir"`
	StaticDir         string   `json:"staticDir,omitempty"`
	LogLevel          string   `json:"logLevel"`
	LogFormat         string   `json:"logFormat"`
	TrustProxyHeaders bool     `json:"trustProxyHeaders"`
	TrustedProxies    []string `json:"trustedProxies"`
	// FrameAncestors are the origins allowed to frame the game (CSP
	// frame-ancestors). "'self'" by default; the arcade launcher's gateway
	// rewrites the header to its own origin anyway.
	FrameAncestors []string `json:"frameAncestors"`

	TLS     TLS     `json:"tls"`
	Sandbox Sandbox `json:"sandbox"`
	Game    Game    `json:"game"`
	Limits  Limits  `json:"limits"`
}

// TLS settings. TLS is on when Cert and Key are both set.
type TLS struct {
	Cert string `json:"cert,omitempty"`
	Key  string `json:"key,omitempty"`
	// RedirectPort opens a plain HTTP listener that redirects to HTTPS and
	// serves ACME http-01 challenges from AcmeWebroot (0 = off).
	RedirectPort int    `json:"redirectPort,omitempty"`
	AcmeWebroot  string `json:"acmeWebroot,omitempty"`
	HSTS         bool   `json:"hsts"`
	MinVersion   string `json:"minVersion"` // "1.2" or "1.3"
}

// Enabled reports whether TLS is configured.
func (t TLS) Enabled() bool { return t.Cert != "" && t.Key != "" }

// Sandbox settings (see internal/sandbox).
type Sandbox struct {
	Enabled          bool     `json:"enabled"`
	User             string   `json:"user,omitempty"`
	Group            string   `json:"group,omitempty"`
	Strict           bool     `json:"strict"`
	NoNewPrivs       bool     `json:"noNewPrivs"`
	Landlock         bool     `json:"landlock"`
	Seccomp          bool     `json:"seccomp"`
	DropCapabilities bool     `json:"dropCapabilities"`
	ExtraReadPaths   []string `json:"extraReadPaths,omitempty"`
}

// Game settings that are sent to the client or used to validate scores.
type Game struct {
	Title             string `json:"title"`
	DefaultDifficulty string `json:"defaultDifficulty"`
	ScoresPerTable    int    `json:"scoresPerTable"`
	MaxNameLength     int    `json:"maxNameLength"`
	// AllowLevelSelect accepts run tokens for runs that start after level 1
	// (the stock client always starts at level 1).
	AllowLevelSelect bool `json:"allowLevelSelect"`
	// Continues overrides the difficulty's number of continues (-1 = the
	// difficulty's default).
	Continues int `json:"continues"`
	// RoundsToWin is the default number of rounds needed to win a match.
	RoundsToWin int `json:"roundsToWin"`
	// RoundTime is the default round time in seconds (0 = no time limit).
	RoundTime int `json:"roundTime"`
	// TouchControls: "auto", "on" or "off".
	TouchControls string `json:"touchControls"`
	// Theme is the default colour theme.
	Theme string `json:"theme"`
	// Graphics is the default way to draw the fighters: "3d" or "2d".
	// Players can change it in the settings.
	Graphics string `json:"graphics"`
	// Music and Announcer are the defaults for those switches in the client.
	Music     bool `json:"music"`
	Announcer bool `json:"announcer"`
	// RunTokenTTL is how long a started run can still submit its score
	// (runs are saved in the browser and can be continued later).
	RunTokenTTL Duration `json:"runTokenTTL"`
	// MaxScorePerSecond bounds a submitted score by the run's play time.
	MaxScorePerSecond int `json:"maxScorePerSecond"`
	// ScoreSecret signs run tokens. Empty = random key kept in dataDir.
	ScoreSecret string `json:"scoreSecret,omitempty"`
}

// Limits protect the server.
type Limits struct {
	RequestsPerMinute int      `json:"requestsPerMinute"`
	ScoresPerMinute   int      `json:"scoresPerMinute"`
	MaxBodyBytes      int64    `json:"maxBodyBytes"`
	MaxHeaderBytes    int      `json:"maxHeaderBytes"`
	ReadTimeout       Duration `json:"readTimeout"`
	WriteTimeout      Duration `json:"writeTimeout"`
	IdleTimeout       Duration `json:"idleTimeout"`
}

// Default returns the built-in configuration.
func Default() *Config {
	return &Config{
		Listen:         "0.0.0.0",
		Port:           8095,
		DataDir:        "data",
		LogLevel:       "info",
		LogFormat:      "text",
		TrustedProxies: []string{"127.0.0.0/8", "::1/128"},
		FrameAncestors: []string{"'self'"},
		TLS:            TLS{MinVersion: "1.2", AcmeWebroot: ""},
		Sandbox: Sandbox{
			Enabled: true, NoNewPrivs: true, Landlock: true, Seccomp: true, DropCapabilities: true,
		},
		Game: Game{
			Title:             "Hoodlum Fighter",
			DefaultDifficulty: "normal",
			ScoresPerTable:    10,
			MaxNameLength:     14,
			AllowLevelSelect:  false,
			Continues:         -1,
			RoundsToWin:       2,
			RoundTime:         99,
			TouchControls:     "auto",
			Theme:             "neon",
			Graphics:          "3d",
			Music:             true,
			Announcer:         true,
			RunTokenTTL:       Duration{7 * 24 * time.Hour},
			MaxScorePerSecond: 8000,
		},
		Limits: Limits{
			RequestsPerMinute: 600,
			ScoresPerMinute:   6,
			MaxBodyBytes:      16 << 10,
			MaxHeaderBytes:    16 << 10,
			ReadTimeout:       Duration{15 * time.Second},
			WriteTimeout:      Duration{30 * time.Second},
			IdleTimeout:       Duration{120 * time.Second},
		},
	}
}

// Options are command line switches that are not configuration.
type Options struct {
	ConfigFile  string
	CheckConfig bool
	PrintConfig bool
	Version     bool
}

// Load builds the configuration from args (without the program name), the
// environment (lookup) and the config file. Usage goes to out.
func Load(args []string, lookup func(string) (string, bool), out io.Writer) (*Config, Options, error) {
	var opts Options
	if v, ok := lookup("HOODLUM_CONFIG"); ok {
		opts.ConfigFile = v
	}
	if p := scanConfigArg(args); p != "" {
		opts.ConfigFile = p
	}
	cfg := Default()
	if opts.ConfigFile != "" {
		if err := cfg.LoadFile(opts.ConfigFile); err != nil {
			return nil, opts, err
		}
	}

	fs := flag.NewFlagSet("hoodlum-fighter", flag.ContinueOnError)
	fs.SetOutput(out)
	fs.Usage = func() {
		fmt.Fprintf(out, "Usage: hoodlum-fighter [flags]\n\nHoodlum Fighter game server. Every flag can also be set as HOODLUM_<NAME>\n(e.g. HOODLUM_PORT=8443) or in the JSON file given with -config.\n\nFlags:\n")
		fs.PrintDefaults()
	}
	fs.StringVar(&opts.ConfigFile, "config", opts.ConfigFile, "JSON configuration `file`")
	fs.BoolVar(&opts.CheckConfig, "check-config", false, "validate the configuration and exit")
	fs.BoolVar(&opts.PrintConfig, "print-config", false, "print the effective configuration as JSON and exit")
	fs.BoolVar(&opts.Version, "version", false, "print the version and exit")
	cfg.bind(fs)

	// Environment first, so that flags win.
	var envErrs []error
	fs.VisitAll(func(f *flag.Flag) {
		switch f.Name {
		case "config", "check-config", "print-config", "version":
			return
		}
		env := "HOODLUM_" + strings.ToUpper(strings.ReplaceAll(f.Name, "-", "_"))
		if v, ok := lookup(env); ok {
			if err := fs.Set(f.Name, v); err != nil {
				envErrs = append(envErrs, fmt.Errorf("%s: %w", env, err))
			}
		}
	})
	if err := errors.Join(envErrs...); err != nil {
		return nil, opts, err
	}
	if err := fs.Parse(args); err != nil {
		return nil, opts, err
	}
	if fs.NArg() > 0 {
		return nil, opts, fmt.Errorf("unexpected arguments: %v", fs.Args())
	}
	return cfg, opts, nil
}

// scanConfigArg finds -config before the full parse (the file must be read
// before flags are applied on top of it).
func scanConfigArg(args []string) string {
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			break
		}
		for _, p := range []string{"-config", "--config"} {
			if a == p && i+1 < len(args) {
				return args[i+1]
			}
			if strings.HasPrefix(a, p+"=") {
				return a[len(p)+1:]
			}
		}
	}
	return ""
}

func (c *Config) bind(fs *flag.FlagSet) {
	fs.StringVar(&c.Listen, "listen", c.Listen, "listen `address` (IP or host name)")
	fs.IntVar(&c.Port, "port", c.Port, "TCP `port` of the game (HTTP, or HTTPS with -tls-cert)")
	fs.StringVar(&c.DataDir, "data-dir", c.DataDir, "`directory` for high scores and the token key")
	fs.StringVar(&c.StaticDir, "static-dir", c.StaticDir, "serve the web client from this `directory` instead of the embedded copy (development)")
	fs.StringVar(&c.LogLevel, "log-level", c.LogLevel, "log `level`: debug, info, warn, error")
	fs.StringVar(&c.LogFormat, "log-format", c.LogFormat, "log `format`: text or json")
	fs.BoolVar(&c.TrustProxyHeaders, "trust-proxy-headers", c.TrustProxyHeaders, "use X-Forwarded-For/-Proto from trusted proxies")
	fs.Var((*listFlag)(&c.TrustedProxies), "trusted-proxies", "comma separated `CIDRs` whose forwarding headers are trusted")
	fs.Var((*listFlag)(&c.FrameAncestors), "frame-ancestors", "comma separated `origins` allowed to embed the game in a frame")

	fs.StringVar(&c.TLS.Cert, "tls-cert", c.TLS.Cert, "TLS certificate chain `file` (PEM); enables HTTPS")
	fs.StringVar(&c.TLS.Key, "tls-key", c.TLS.Key, "TLS private key `file` (PEM)")
	fs.IntVar(&c.TLS.RedirectPort, "tls-redirect-port", c.TLS.RedirectPort, "plain HTTP `port` redirecting to HTTPS and serving ACME challenges (0 = off)")
	fs.StringVar(&c.TLS.AcmeWebroot, "acme-webroot", c.TLS.AcmeWebroot, "`directory` served at /.well-known/acme-challenge/ on the redirect port")
	fs.BoolVar(&c.TLS.HSTS, "hsts", c.TLS.HSTS, "send Strict-Transport-Security")
	fs.StringVar(&c.TLS.MinVersion, "tls-min-version", c.TLS.MinVersion, "minimum TLS `version`: 1.2 or 1.3")

	fs.BoolVar(&c.Sandbox.Enabled, "sandbox", c.Sandbox.Enabled, "confine the process (Landlock, seccomp, capabilities, no_new_privs)")
	fs.StringVar(&c.Sandbox.User, "sandbox-user", c.Sandbox.User, "`user` to switch to when started as root")
	fs.StringVar(&c.Sandbox.Group, "sandbox-group", c.Sandbox.Group, "`group` to switch to when started as root")
	fs.BoolVar(&c.Sandbox.Strict, "sandbox-strict", c.Sandbox.Strict, "fail if a sandbox mechanism is not available")
	fs.BoolVar(&c.Sandbox.Landlock, "landlock", c.Sandbox.Landlock, "apply Landlock (with -sandbox)")
	fs.BoolVar(&c.Sandbox.Seccomp, "seccomp", c.Sandbox.Seccomp, "apply the seccomp filter (with -sandbox)")

	fs.StringVar(&c.Game.Title, "title", c.Game.Title, "game `title` shown in the browser")
	fs.StringVar(&c.Game.DefaultDifficulty, "difficulty", c.Game.DefaultDifficulty, "default `difficulty`: "+strings.Join(Difficulties, ", "))
	fs.IntVar(&c.Game.ScoresPerTable, "scores-per-table", c.Game.ScoresPerTable, "`entries` per high score table")
	fs.IntVar(&c.Game.MaxNameLength, "max-name-length", c.Game.MaxNameLength, "maximum player name `length`")
	fs.BoolVar(&c.Game.AllowLevelSelect, "level-select", c.Game.AllowLevelSelect, "accept runs that start after level 1")
	fs.IntVar(&c.Game.Continues, "continues", c.Game.Continues, "continues per arcade run (-1 = difficulty default)")
	fs.IntVar(&c.Game.RoundsToWin, "rounds", c.Game.RoundsToWin, "default rounds needed to win a match (1..3)")
	fs.IntVar(&c.Game.RoundTime, "round-time", c.Game.RoundTime, "default round time in `seconds` (0 = unlimited, else 20..99)")
	fs.StringVar(&c.Game.TouchControls, "touch-controls", c.Game.TouchControls, "on-screen controls: auto, on, off")
	fs.StringVar(&c.Game.Theme, "theme", c.Game.Theme, "default colour `theme`: "+strings.Join(Themes, ", "))
	fs.StringVar(&c.Game.Graphics, "graphics", c.Game.Graphics, "default fighter `graphics`: "+strings.Join(GraphicsModes, ", "))
	fs.BoolVar(&c.Game.Music, "music", c.Game.Music, "music on by default")
	fs.BoolVar(&c.Game.Announcer, "announcer", c.Game.Announcer, "announcer voice on by default")
	fs.Var(&c.Game.RunTokenTTL, "run-token-ttl", "how long a run may take before its score is refused (`duration`)")
	fs.IntVar(&c.Game.MaxScorePerSecond, "max-score-per-second", c.Game.MaxScorePerSecond, "plausibility bound for submitted scores")
	fs.StringVar(&c.Game.ScoreSecret, "score-secret", c.Game.ScoreSecret, "`secret` for run tokens (default: random key in the data dir)")

	fs.IntVar(&c.Limits.RequestsPerMinute, "rate-limit", c.Limits.RequestsPerMinute, "requests per minute per client IP (0 = off)")
	fs.IntVar(&c.Limits.ScoresPerMinute, "score-rate-limit", c.Limits.ScoresPerMinute, "score submissions per minute per client IP")
	fs.Var(&c.Limits.ReadTimeout, "read-timeout", "HTTP read `timeout`")
	fs.Var(&c.Limits.WriteTimeout, "write-timeout", "HTTP write `timeout`")
	fs.Var(&c.Limits.IdleTimeout, "idle-timeout", "HTTP keep-alive idle `timeout`")
}

// LoadFile merges a JSON file into c. Unknown keys are rejected so that
// typos do not silently fall back to defaults.
func (c *Config) LoadFile(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("reading config: %w", err)
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(c); err != nil {
		return fmt.Errorf("config %s: %w", path, err)
	}
	if dec.More() {
		return fmt.Errorf("config %s: trailing data", path)
	}
	return nil
}

// Validate checks the configuration and returns all problems at once.
func (c *Config) Validate() error {
	var errs []error
	bad := func(f string, a ...any) { errs = append(errs, fmt.Errorf(f, a...)) }

	if c.Listen != "" && net.ParseIP(strings.Trim(c.Listen, "[]")) == nil && !validHost(c.Listen) {
		bad("listen: %q is not an IP address or host name", c.Listen)
	}
	if c.Port < 0 || c.Port > 65535 {
		bad("port: %d out of range", c.Port)
	}
	if c.DataDir == "" {
		bad("dataDir: must be set")
	}
	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		bad("logLevel: %q (want debug, info, warn or error)", c.LogLevel)
	}
	switch c.LogFormat {
	case "text", "json":
	default:
		bad("logFormat: %q (want text or json)", c.LogFormat)
	}
	for _, p := range c.TrustedProxies {
		if _, err := netip.ParsePrefix(p); err != nil {
			if _, err2 := netip.ParseAddr(p); err2 != nil {
				bad("trustedProxies: %q is not a CIDR or address", p)
			}
		}
	}
	for _, a := range c.FrameAncestors {
		if !validSource(a) {
			bad("frameAncestors: %q is not a valid CSP source", a)
		}
	}
	if (c.TLS.Cert == "") != (c.TLS.Key == "") {
		bad("tls: cert and key must be set together")
	}
	if c.TLS.RedirectPort != 0 {
		if !c.TLS.Enabled() {
			bad("tls.redirectPort needs tls.cert and tls.key")
		}
		if c.TLS.RedirectPort < 0 || c.TLS.RedirectPort > 65535 || c.TLS.RedirectPort == c.Port {
			bad("tls.redirectPort: %d is invalid", c.TLS.RedirectPort)
		}
	}
	switch c.TLS.MinVersion {
	case "1.2", "1.3":
	default:
		bad("tls.minVersion: %q (want 1.2 or 1.3)", c.TLS.MinVersion)
	}
	if !contains(Difficulties, c.Game.DefaultDifficulty) {
		bad("game.defaultDifficulty: %q (want one of %s)", c.Game.DefaultDifficulty, strings.Join(Difficulties, ", "))
	}
	if c.Game.ScoresPerTable < 1 || c.Game.ScoresPerTable > 100 {
		bad("game.scoresPerTable: %d (1..100)", c.Game.ScoresPerTable)
	}
	if c.Game.MaxNameLength < 3 || c.Game.MaxNameLength > 24 {
		bad("game.maxNameLength: %d (3..24)", c.Game.MaxNameLength)
	}
	if c.Game.Continues < -1 || c.Game.Continues > 99 {
		bad("game.continues: %d (-1..99)", c.Game.Continues)
	}
	if c.Game.RoundsToWin < 1 || c.Game.RoundsToWin > 3 {
		bad("game.roundsToWin: %d (1..3)", c.Game.RoundsToWin)
	}
	if c.Game.RoundTime != 0 && (c.Game.RoundTime < 20 || c.Game.RoundTime > 99) {
		bad("game.roundTime: %d (0 or 20..99)", c.Game.RoundTime)
	}
	if !contains(GraphicsModes, c.Game.Graphics) {
		bad("game.graphics: %q (want one of %s)", c.Game.Graphics, strings.Join(GraphicsModes, ", "))
	}
	if !contains(Themes, c.Game.Theme) {
		bad("game.theme: %q (want one of %s)", c.Game.Theme, strings.Join(Themes, ", "))
	}
	if c.Game.RunTokenTTL.Duration < time.Minute || c.Game.RunTokenTTL.Duration > 90*24*time.Hour {
		bad("game.runTokenTTL: %v (1m..2160h)", c.Game.RunTokenTTL.Duration)
	}
	switch c.Game.TouchControls {
	case "auto", "on", "off":
	default:
		bad("game.touchControls: %q (want auto, on or off)", c.Game.TouchControls)
	}
	if c.Game.MaxScorePerSecond < 1 {
		bad("game.maxScorePerSecond: must be positive")
	}
	if len([]rune(c.Game.Title)) == 0 || len([]rune(c.Game.Title)) > 60 {
		bad("game.title: 1..60 characters")
	}
	if c.Game.ScoreSecret != "" && len(c.Game.ScoreSecret) < 16 {
		bad("game.scoreSecret: at least 16 characters")
	}
	if c.Limits.RequestsPerMinute < 0 || c.Limits.ScoresPerMinute < 1 {
		bad("limits: requestsPerMinute must be >= 0 and scoresPerMinute >= 1")
	}
	if c.Limits.MaxBodyBytes < 1024 || c.Limits.MaxHeaderBytes < 4096 {
		bad("limits: maxBodyBytes >= 1024 and maxHeaderBytes >= 4096")
	}
	for n, d := range map[string]Duration{"readTimeout": c.Limits.ReadTimeout, "writeTimeout": c.Limits.WriteTimeout, "idleTimeout": c.Limits.IdleTimeout} {
		if d.Duration <= 0 {
			bad("limits.%s: must be positive", n)
		}
	}
	return errors.Join(errs...)
}

// Addr is the main listen address.
func (c *Config) Addr() string {
	return net.JoinHostPort(strings.Trim(c.Listen, "[]"), strconv.Itoa(c.Port))
}

// RedirectAddr is the HTTP redirect listen address.
func (c *Config) RedirectAddr() string {
	return net.JoinHostPort(strings.Trim(c.Listen, "[]"), strconv.Itoa(c.TLS.RedirectPort))
}

// ScoresPath is the high score file.
func (c *Config) ScoresPath() string { return filepath.Join(c.DataDir, "scores.json") }

// SecretPath is the file holding the random token key.
func (c *Config) SecretPath() string { return filepath.Join(c.DataDir, "secret.key") }

func validHost(h string) bool {
	if len(h) == 0 || len(h) > 253 {
		return false
	}
	for _, l := range strings.Split(h, ".") {
		if l == "" || len(l) > 63 {
			return false
		}
		for _, r := range l {
			if !(r == '-' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9') {
				return false
			}
		}
	}
	return true
}

func validSource(s string) bool {
	switch s {
	case "'self'", "'none'", "*":
		return true
	}
	if strings.ContainsAny(s, " ;,'\"\n\r\t") || s == "" {
		return false
	}
	return strings.HasPrefix(s, "https://") || strings.HasPrefix(s, "http://") || strings.HasSuffix(s, ":")
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

// Duration is a time.Duration that reads "30s" or a number of seconds.
type Duration struct{ time.Duration }

// UnmarshalJSON implements json.Unmarshaler.
func (d *Duration) UnmarshalJSON(b []byte) error {
	if len(b) > 0 && b[0] == '"' {
		var s string
		if err := json.Unmarshal(b, &s); err != nil {
			return err
		}
		return d.Set(s)
	}
	var n float64
	if err := json.Unmarshal(b, &n); err != nil {
		return fmt.Errorf("duration: %w", err)
	}
	d.Duration = time.Duration(n * float64(time.Second))
	return nil
}

// MarshalJSON implements json.Marshaler.
func (d Duration) MarshalJSON() ([]byte, error) { return json.Marshal(d.Duration.String()) }

// Set implements flag.Value.
func (d *Duration) Set(s string) error {
	v, err := time.ParseDuration(s)
	if err != nil {
		if n, err2 := strconv.ParseFloat(s, 64); err2 == nil {
			v = time.Duration(n * float64(time.Second))
		} else {
			return err
		}
	}
	d.Duration = v
	return nil
}

type listFlag []string

func (l *listFlag) String() string {
	if l == nil {
		return ""
	}
	return strings.Join(*l, ",")
}

func (l *listFlag) Set(s string) error {
	*l = nil
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			*l = append(*l, p)
		}
	}
	return nil
}
