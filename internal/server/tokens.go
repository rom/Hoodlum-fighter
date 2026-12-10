package server

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"sync"
	"time"
)

// Run tokens bind a submitted score to a run started on this server.
// Layout before base64url: nonce(16) | startUnixMilli(8) | difficulty(1) | level(1) | mac(32).
//
// The game runs in the browser, so no server can fully prevent cheating.
// Tokens make naive forged submissions fail, give a plausibility bound
// (score against play time) and are single use.

const (
	nonceLen   = 16
	payloadLen = nonceLen + 8 + 1 + 1
	macLen     = 32
)

var (
	errBadToken     = errors.New("invalid run token")
	errExpiredToken = errors.New("run token expired")
	errUsedToken    = errors.New("run token already used")
)

type tokenIssuer struct {
	key  []byte
	ttl  time.Duration
	now  func() time.Time
	mu   sync.Mutex
	used map[[nonceLen]byte]time.Time
}

func newTokenIssuer(key []byte, ttl time.Duration) *tokenIssuer {
	return &tokenIssuer{key: key, ttl: ttl, now: time.Now, used: map[[nonceLen]byte]time.Time{}}
}

func (t *tokenIssuer) mac(p []byte) []byte {
	m := hmac.New(sha256.New, t.key)
	m.Write(p)
	return m.Sum(nil)
}

// Issue creates a token for a run on difficulty index d starting at level.
func (t *tokenIssuer) Issue(d, level int) (string, error) {
	buf := make([]byte, payloadLen, payloadLen+macLen)
	if _, err := rand.Read(buf[:nonceLen]); err != nil {
		return "", err
	}
	binary.BigEndian.PutUint64(buf[nonceLen:], uint64(t.now().UnixMilli()))
	buf[nonceLen+8] = byte(d)
	buf[nonceLen+9] = byte(level)
	buf = append(buf, t.mac(buf)...)
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

type tokenInfo struct {
	nonce      [nonceLen]byte
	start      time.Time
	difficulty int
	level      int
}

// Parse verifies a token without consuming it.
func (t *tokenIssuer) Parse(tok string) (tokenInfo, error) {
	var ti tokenInfo
	if len(tok) > 128 {
		return ti, errBadToken
	}
	b, err := base64.RawURLEncoding.DecodeString(tok)
	if err != nil || len(b) != payloadLen+macLen {
		return ti, errBadToken
	}
	if !hmac.Equal(t.mac(b[:payloadLen]), b[payloadLen:]) {
		return ti, errBadToken
	}
	copy(ti.nonce[:], b[:nonceLen])
	ti.start = time.UnixMilli(int64(binary.BigEndian.Uint64(b[nonceLen:])))
	ti.difficulty = int(b[nonceLen+8])
	ti.level = int(b[nonceLen+9])
	now := t.now()
	if now.Sub(ti.start) > t.ttl || ti.start.After(now.Add(time.Minute)) {
		return ti, errExpiredToken
	}
	return ti, nil
}

// Consume marks a token as used. It fails if it was used before.
func (t *tokenIssuer) Consume(ti tokenInfo) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	if len(t.used) > 4096 {
		for n, at := range t.used {
			if now.Sub(at) > t.ttl+time.Minute {
				delete(t.used, n)
			}
		}
	}
	if _, ok := t.used[ti.nonce]; ok {
		return errUsedToken
	}
	t.used[ti.nonce] = ti.start
	return nil
}
