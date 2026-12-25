// Package server implements the HTTP(S) server: the embedded web client,
// the JSON API (configuration, run tokens, high scores), security headers,
// rate limits and TLS with hot reload.
package server

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/rom/hoodlum-fighter/internal/config"
	"github.com/rom/hoodlum-fighter/internal/scores"
)

// Version is set at build time with -ldflags "-X ...server.Version=...".
var Version = "dev"

// Server is the game server.
type Server struct {
	cfg     *config.Config
	web     fs.FS
	store   *scores.Store
	tokens  *tokenIssuer
	log     *slog.Logger
	certs   *certStore
	limit   *limiter
	scoreRL *limiter
	proxies []netip.Prefix
	csp     string
	mux     *http.ServeMux
	started time.Time
	gzCache sync.Map // static file name + ETag -> gzip bytes
}

// New creates the server. secret keys the run tokens.
func New(cfg *config.Config, web fs.FS, store *scores.Store, secret []byte, log *slog.Logger) (*Server, error) {
	s := &Server{
		cfg: cfg, web: web, store: store, log: log,
		tokens:  newTokenIssuer(secret, cfg.Game.RunTokenTTL.Duration),
		limit:   newLimiter(cfg.Limits.RequestsPerMinute),
		scoreRL: newLimiter(cfg.Limits.ScoresPerMinute),
		started: time.Now(),
	}
	for _, p := range cfg.TrustedProxies {
		if pr, err := netip.ParsePrefix(p); err == nil {
			s.proxies = append(s.proxies, pr.Masked())
		} else if a, err := netip.ParseAddr(p); err == nil {
			s.proxies = append(s.proxies, netip.PrefixFrom(a, a.BitLen()))
		}
	}
	if cfg.TLS.Enabled() {
		c, err := newCertStore(cfg.TLS.Cert, cfg.TLS.Key, log)
		if err != nil {
			return nil, err
		}
		s.certs = c
	}
	s.csp = strings.Join([]string{
		"default-src 'self'",
		"script-src 'self'",
		"style-src 'self'",
		"img-src 'self' data: blob:",
		"font-src 'self'",
		"connect-src 'self'",
		"media-src 'self' blob:",
		"worker-src 'self'",
		"manifest-src 'self'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'none'",
		"frame-ancestors " + strings.Join(cfg.FrameAncestors, " "),
	}, "; ")

	m := http.NewServeMux()
	m.HandleFunc("GET /healthz", s.health)
	m.HandleFunc("GET /api/config", s.apiConfig)
	m.HandleFunc("POST /api/run", s.apiRun)
	m.HandleFunc("GET /api/scores", s.apiScores)
	m.HandleFunc("POST /api/scores", s.apiSubmit)
	m.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "no such endpoint")
	})
	m.Handle("/", s.static())
	s.mux = m
	return s, nil
}

// Handler returns the main handler with all middleware.
func (s *Server) Handler() http.Handler { return s.middleware(s.mux) }

// TLSConfig returns the TLS configuration (nil without TLS).
func (s *Server) TLSConfig() *tls.Config {
	if s.certs == nil {
		return nil
	}
	min := uint16(tls.VersionTLS12)
	if s.cfg.TLS.MinVersion == "1.3" {
		min = tls.VersionTLS13
	}
	return &tls.Config{
		MinVersion:     min,
		GetCertificate: s.certs.get,
		NextProtos:     []string{"h2", "http/1.1"},
		CipherSuites: []uint16{ // TLS 1.2 only; 1.3 suites are not configurable
			tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256, tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
			tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384, tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
			tls.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256, tls.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256,
		},
	}
}

// ReloadTLS reloads the certificate (SIGHUP).
func (s *Server) ReloadTLS() error {
	if s.certs == nil {
		return nil
	}
	return s.certs.Reload()
}

// WatchTLS reloads the certificate when its files change, until ctx ends.
func (s *Server) WatchTLS(ctx context.Context, every time.Duration) {
	if s.certs == nil {
		return
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.certs.ReloadIfChanged()
		}
	}
}

// HTTPServer builds an http.Server for h with the configured limits.
func (s *Server) HTTPServer(h http.Handler) *http.Server {
	return &http.Server{
		Handler:           h,
		TLSConfig:         s.TLSConfig(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       s.cfg.Limits.ReadTimeout.Duration,
		WriteTimeout:      s.cfg.Limits.WriteTimeout.Duration,
		IdleTimeout:       s.cfg.Limits.IdleTimeout.Duration,
		MaxHeaderBytes:    s.cfg.Limits.MaxHeaderBytes,
		ErrorLog:          slog.NewLogLogger(s.log.Handler(), slog.LevelDebug),
	}
}

// RedirectHandler answers ACME http-01 challenges and redirects everything
// else to HTTPS.
func (s *Server) RedirectHandler() http.Handler {
	var acme http.Handler = http.NotFoundHandler()
	if s.cfg.TLS.AcmeWebroot != "" {
		dir := http.Dir(s.cfg.TLS.AcmeWebroot)
		acme = http.StripPrefix("/.well-known/acme-challenge/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			name := r.URL.Path
			if name == "" || strings.ContainsAny(name, "/\\") || strings.HasPrefix(name, ".") {
				http.NotFound(w, r)
				return
			}
			f, err := dir.Open("/.well-known/acme-challenge/" + name)
			if err != nil {
				f, err = dir.Open("/" + name)
			}
			if err != nil {
				http.NotFound(w, r)
				return
			}
			defer f.Close()
			st, err := f.Stat()
			if err != nil || st.IsDir() || st.Size() > 4096 {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "text/plain")
			http.ServeContent(w, r, name, st.ModTime(), f)
		}))
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/.well-known/acme-challenge/") {
			acme.ServeHTTP(w, r)
			return
		}
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if host == "" || !validRequestHost(host) {
			http.Error(w, "bad host", http.StatusBadRequest)
			return
		}
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
		if s.cfg.Port != 443 {
			host += ":" + strconv.Itoa(s.cfg.Port)
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "use HTTPS", http.StatusBadRequest)
			return
		}
		http.Redirect(w, r, "https://"+host+r.URL.RequestURI(), http.StatusMovedPermanently)
	})
}

func validRequestHost(h string) bool {
	if _, err := netip.ParseAddr(strings.Trim(h, "[]")); err == nil {
		return true
	}
	for _, r := range h {
		if !(r == '-' || r == '.' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9') {
			return false
		}
	}
	return len(h) <= 253
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte("ok\n"))
}

// middleware adds security headers, rate limiting, logging and panic
// recovery.
func (s *Server) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		ip := s.clientIP(r)
		h := w.Header()
		h.Set("Content-Security-Policy", s.csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), browsing-topics=()")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("X-Permitted-Cross-Domain-Policies", "none")
		if len(s.cfg.FrameAncestors) == 1 && s.cfg.FrameAncestors[0] == "'self'" {
			h.Set("X-Frame-Options", "SAMEORIGIN")
		}
		if s.certs != nil && s.cfg.TLS.HSTS {
			h.Set("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
		}
		if r.URL.Path != "/healthz" && !s.limit.Allow(ip) {
			h.Set("Retry-After", "10")
			writeError(w, http.StatusTooManyRequests, "too many requests")
			return
		}
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodPost:
		default:
			h.Set("Allow", "GET, HEAD, POST")
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		rec := &statusRecorder{ResponseWriter: w, status: 200}
		defer func() {
			if p := recover(); p != nil {
				if p == http.ErrAbortHandler {
					panic(p)
				}
				s.log.Error("panic in handler", "path", r.URL.Path, "panic", p)
				if !rec.wrote {
					writeError(rec, http.StatusInternalServerError, "internal error")
				}
			}
			s.log.Debug("request", "method", r.Method, "path", r.URL.Path, "status", rec.status, "ip", ip, "dur", time.Since(start))
		}()
		next.ServeHTTP(rec, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (r *statusRecorder) WriteHeader(c int) {
	if !r.wrote {
		r.status, r.wrote = c, true
	}
	r.ResponseWriter.WriteHeader(c)
}

func (r *statusRecorder) Write(b []byte) (int, error) {
	r.wrote = true
	return r.ResponseWriter.Write(b)
}

func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

// clientIP returns the client address, honouring X-Forwarded-For only from
// trusted proxies (the right-most untrusted address wins).
func (s *Server) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if !s.cfg.TrustProxyHeaders {
		return host
	}
	a, err := netip.ParseAddr(host)
	if err != nil || !s.trusted(a) {
		return host
	}
	parts := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(parts) - 1; i >= 0; i-- {
		p := strings.TrimSpace(parts[i])
		pa, err := netip.ParseAddr(p)
		if err != nil {
			break
		}
		if !s.trusted(pa) {
			return pa.String()
		}
		host = pa.String()
	}
	return host
}

func (s *Server) trusted(a netip.Addr) bool {
	a = a.Unmap()
	for _, p := range s.proxies {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// static serves the web client. Files are small; everything is revalidated
// (no-cache) so an upgrade is picked up at once, with ETags from content.
func (s *Server) static() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		p := path.Clean("/" + r.URL.Path)
		if p == "/" {
			p = "/index.html"
		}
		name := strings.TrimPrefix(p, "/")
		if strings.HasPrefix(name, ".") || strings.Contains(name, "/.") || strings.HasSuffix(name, ".go") {
			http.NotFound(w, r)
			return
		}
		f, err := s.web.Open(name)
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				http.NotFound(w, r)
			} else {
				http.Error(w, "error", http.StatusInternalServerError)
			}
			return
		}
		defer f.Close()
		st, err := f.Stat()
		if err != nil || st.IsDir() {
			http.NotFound(w, r)
			return
		}
		rs, ok := f.(interface {
			Read([]byte) (int, error)
			Seek(int64, int) (int64, error)
		})
		if !ok {
			http.Error(w, "error", http.StatusInternalServerError)
			return
		}
		h := w.Header()
		h.Set("Cache-Control", "no-cache")
		etag := strconv.FormatInt(st.ModTime().UnixNano(), 36) + "-" + strconv.FormatInt(st.Size(), 36) + "-" + Version
		if strings.HasSuffix(name, ".webmanifest") {
			h.Set("Content-Type", "application/manifest+json")
		}
		if compressible(name) && st.Size() >= 1024 {
			h.Add("Vary", "Accept-Encoding")
			if acceptsGzip(r) {
				if gz := s.gzipped(name, etag, rs); gz != nil {
					h.Set("Content-Encoding", "gzip")
					h.Set("ETag", `"`+etag+`-gz"`)
					if h.Get("Content-Type") == "" {
						if ct := mime.TypeByExtension(path.Ext(name)); ct != "" {
							h.Set("Content-Type", ct)
						}
					}
					http.ServeContent(w, r, name, st.ModTime(), bytes.NewReader(gz))
					return
				}
			}
		}
		h.Set("ETag", `"`+etag+`"`)
		http.ServeContent(w, r, name, st.ModTime(), rs)
	})
}

// compressible reports whether a static file is text worth compressing.
func compressible(name string) bool {
	switch path.Ext(name) {
	case ".js", ".css", ".html", ".svg", ".json", ".webmanifest":
		return true
	}
	return false
}

// acceptsGzip reports whether the client accepts gzip (and did not give it q=0).
func acceptsGzip(r *http.Request) bool {
	for _, part := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		enc, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		if !strings.EqualFold(strings.TrimSpace(enc), "gzip") {
			continue
		}
		for _, p := range strings.Split(params, ";") {
			k, v, _ := strings.Cut(strings.TrimSpace(p), "=")
			if strings.EqualFold(k, "q") {
				if q, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil && q == 0 {
					return false
				}
			}
		}
		return true
	}
	return false
}

// gzipped returns the gzip-compressed content of a static file, compressing
// it on first use. The cache is keyed by the file's ETag, so a changed file
// (with -static-dir) is compressed again.
func (s *Server) gzipped(name, etag string, rs io.ReadSeeker) []byte {
	key := name + "\x00" + etag
	if v, ok := s.gzCache.Load(key); ok {
		return v.([]byte)
	}
	if _, err := rs.Seek(0, io.SeekStart); err != nil {
		return nil
	}
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	if _, err := io.Copy(zw, rs); err != nil {
		return nil
	}
	if err := zw.Close(); err != nil {
		return nil
	}
	if _, err := rs.Seek(0, io.SeekStart); err != nil {
		return nil
	}
	b := buf.Bytes()
	s.gzCache.Store(key, b)
	return b
}

// LoadOrCreateSecret returns the configured secret or a random key kept in
// path (created on first start with mode 0600).
func LoadOrCreateSecret(configured, path string) ([]byte, error) {
	if configured != "" {
		return []byte(configured), nil
	}
	if b, err := os.ReadFile(path); err == nil && len(b) >= 32 {
		return b, nil
	}
	key := make([]byte, 32)
	if _, err := randRead(key); err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, key, 0o600); err != nil {
		return nil, err
	}
	return key, nil
}
