// Command hoodlum-fighter serves Hoodlum Fighter, a street-fighting arcade game for the
// browser, together with its high score API.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/rom/hoodlum-fighter/internal/config"
	"github.com/rom/hoodlum-fighter/internal/sandbox"
	"github.com/rom/hoodlum-fighter/internal/scores"
	"github.com/rom/hoodlum-fighter/internal/server"
	"github.com/rom/hoodlum-fighter/web"
)

func main() {
	if err := run(); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			os.Exit(0)
		}
		fmt.Fprintln(os.Stderr, "hoodlum-fighter:", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, opts, err := config.Load(os.Args[1:], os.LookupEnv, os.Stderr)
	if err != nil {
		return err
	}
	if opts.Version {
		fmt.Println("hoodlum-fighter", server.Version)
		return nil
	}
	if err := cfg.Validate(); err != nil {
		return fmt.Errorf("invalid configuration:\n%w", err)
	}
	if opts.PrintConfig {
		c := *cfg
		if c.Game.ScoreSecret != "" {
			c.Game.ScoreSecret = "********"
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(c)
	}
	if opts.CheckConfig {
		fmt.Println("configuration OK")
		return nil
	}

	log := newLogger(cfg)
	slog.SetDefault(log)

	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return fmt.Errorf("data dir: %w", err)
	}
	secret, err := server.LoadOrCreateSecret(cfg.Game.ScoreSecret, cfg.SecretPath())
	if err != nil {
		return fmt.Errorf("token key: %w", err)
	}
	store, err := scores.Open(cfg.ScoresPath(), cfg.Game.ScoresPerTable, config.Difficulties)
	if err != nil {
		return fmt.Errorf("high scores: %w", err)
	}

	var webFS fs.FS = web.FS()
	if cfg.StaticDir != "" {
		webFS = os.DirFS(cfg.StaticDir)
	}
	// Load lazily initialised tables that read system files before the
	// sandbox hides those files.
	_ = mime.TypeByExtension(".html")
	_ = time.Now().Local().String()

	srv, err := server.New(cfg, webFS, store, secret, log)
	if err != nil {
		return err
	}

	// Open the listeners while we may still hold CAP_NET_BIND_SERVICE.
	ln, err := net.Listen("tcp", cfg.Addr())
	if err != nil {
		return fmt.Errorf("listen %s: %w", cfg.Addr(), err)
	}
	ports := []int{ln.Addr().(*net.TCPAddr).Port}
	var rln net.Listener
	if cfg.TLS.Enabled() && cfg.TLS.RedirectPort != 0 {
		if rln, err = net.Listen("tcp", cfg.RedirectAddr()); err != nil {
			return fmt.Errorf("listen %s: %w", cfg.RedirectAddr(), err)
		}
		ports = append(ports, cfg.TLS.RedirectPort)
	}

	if cfg.Sandbox.Enabled {
		ro := append([]string{}, cfg.Sandbox.ExtraReadPaths...)
		if cfg.StaticDir != "" {
			ro = append(ro, cfg.StaticDir)
		}
		if cfg.TLS.Enabled() {
			// Directories, so that renewed files (new inodes) are readable.
			ro = append(ro, filepath.Dir(cfg.TLS.Cert), filepath.Dir(cfg.TLS.Key))
		}
		if cfg.TLS.AcmeWebroot != "" {
			ro = append(ro, cfg.TLS.AcmeWebroot)
		}
		rep, err := sandbox.Apply(sandbox.Options{
			User: cfg.Sandbox.User, Group: cfg.Sandbox.Group,
			NoNewPrivs: cfg.Sandbox.NoNewPrivs, Landlock: cfg.Sandbox.Landlock,
			Seccomp: cfg.Sandbox.Seccomp, DropCaps: cfg.Sandbox.DropCapabilities,
			ReadOnly: ro, ReadWrite: []string{cfg.DataDir},
			BindPorts: ports, Strict: cfg.Sandbox.Strict, Log: log,
		})
		if err != nil {
			return fmt.Errorf("sandbox: %w", err)
		}
		log.Info("sandbox applied", "userSwitched", rep.UserSwitched, "noNewPrivs", rep.NoNewPrivs,
			"landlockABI", rep.LandlockABI, "capsDropped", rep.CapsDropped, "seccomp", rep.Seccomp)
	} else {
		log.Warn("sandbox disabled")
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	hup := make(chan os.Signal, 1)
	signal.Notify(hup, syscall.SIGHUP)
	go func() {
		for range hup {
			if err := srv.ReloadTLS(); err != nil {
				log.Error("TLS reload failed, keeping the old certificate", "err", err)
			}
		}
	}()
	go srv.WatchTLS(ctx, time.Minute)

	main := srv.HTTPServer(srv.Handler())
	var servers []*http.Server
	var wg sync.WaitGroup
	errc := make(chan error, 2)
	serve := func(hs *http.Server, l net.Listener, tlsOn bool) {
		servers = append(servers, hs)
		wg.Add(1)
		go func() {
			defer wg.Done()
			var err error
			if tlsOn {
				err = hs.ServeTLS(l, "", "")
			} else {
				err = hs.Serve(l)
			}
			if err != nil && !errors.Is(err, http.ErrServerClosed) {
				errc <- err
			}
		}()
	}
	scheme := "http"
	if cfg.TLS.Enabled() {
		scheme = "https"
	}
	serve(main, ln, cfg.TLS.Enabled())
	if rln != nil {
		serve(srv.HTTPServer(srv.RedirectHandler()), rln, false)
		log.Info("redirecting HTTP to HTTPS", "addr", rln.Addr().String())
	}
	log.Info("Hoodlum Fighter ready", "url", fmt.Sprintf("%s://%s/", scheme, ln.Addr().String()), "version", server.Version)

	select {
	case <-ctx.Done():
		log.Info("shutting down")
	case err := <-errc:
		log.Error("server failed", "err", err)
		stop()
	}
	sctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, hs := range servers {
		_ = hs.Shutdown(sctx)
	}
	wg.Wait()
	return nil
}

func newLogger(cfg *config.Config) *slog.Logger {
	var lvl slog.Level
	_ = lvl.UnmarshalText([]byte(cfg.LogLevel))
	o := &slog.HandlerOptions{Level: lvl}
	if cfg.LogFormat == "json" {
		return slog.New(slog.NewJSONHandler(os.Stderr, o))
	}
	return slog.New(slog.NewTextHandler(os.Stderr, o))
}
