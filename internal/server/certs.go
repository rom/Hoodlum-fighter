package server

import (
	"crypto/tls"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

// certStore holds the current certificate and reloads it on demand
// (SIGHUP) or when the files change, without dropping connections.
type certStore struct {
	certFile, keyFile string
	log               *slog.Logger
	cur               atomic.Pointer[tls.Certificate]
	mu                sync.Mutex
	mtime             time.Time
}

func newCertStore(certFile, keyFile string, log *slog.Logger) (*certStore, error) {
	c := &certStore{certFile: certFile, keyFile: keyFile, log: log}
	if err := c.Reload(); err != nil {
		return nil, err
	}
	return c, nil
}

// Reload reads the key pair again. The old one stays in use on error.
func (c *certStore) Reload() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	pair, err := tls.LoadX509KeyPair(c.certFile, c.keyFile)
	if err != nil {
		return fmt.Errorf("loading TLS key pair: %w", err)
	}
	c.cur.Store(&pair)
	c.mtime = c.modTime()
	if pair.Leaf != nil {
		c.log.Info("TLS certificate loaded", "subject", pair.Leaf.Subject.String(), "dns", pair.Leaf.DNSNames, "notAfter", pair.Leaf.NotAfter)
	}
	return nil
}

func (c *certStore) modTime() time.Time {
	var t time.Time
	for _, f := range []string{c.certFile, c.keyFile} {
		if st, err := os.Stat(f); err == nil && st.ModTime().After(t) {
			t = st.ModTime()
		}
	}
	return t
}

// ReloadIfChanged reloads when a file's modification time changed.
func (c *certStore) ReloadIfChanged() {
	c.mu.Lock()
	changed := c.modTime().After(c.mtime)
	c.mu.Unlock()
	if changed {
		if err := c.Reload(); err != nil {
			c.log.Warn("TLS reload failed, keeping the old certificate", "err", err)
		}
	}
}

func (c *certStore) get(*tls.ClientHelloInfo) (*tls.Certificate, error) { return c.cur.Load(), nil }
