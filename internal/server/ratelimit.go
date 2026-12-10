package server

import (
	"sync"
	"time"
)

// limiter is a per-key token bucket: rate tokens per minute, burst = rate.
type limiter struct {
	rate float64 // tokens per second
	cap  float64
	now  func() time.Time

	mu      sync.Mutex
	buckets map[string]*bucket
	sweep   time.Time
}

type bucket struct {
	tokens float64
	last   time.Time
}

func newLimiter(perMinute int) *limiter {
	if perMinute <= 0 {
		return nil
	}
	return &limiter{rate: float64(perMinute) / 60, cap: float64(perMinute), now: time.Now, buckets: map[string]*bucket{}}
}

// Allow takes one token for key. A nil limiter allows everything.
func (l *limiter) Allow(key string) bool {
	if l == nil {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if now.Sub(l.sweep) > time.Minute {
		for k, b := range l.buckets {
			if now.Sub(b.last) > 10*time.Minute {
				delete(l.buckets, k)
			}
		}
		l.sweep = now
	}
	b, ok := l.buckets[key]
	if !ok {
		if len(l.buckets) > 100000 { // memory bound under address floods
			return false
		}
		b = &bucket{tokens: l.cap, last: now}
		l.buckets[key] = b
	}
	b.tokens += now.Sub(b.last).Seconds() * l.rate
	if b.tokens > l.cap {
		b.tokens = l.cap
	}
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}
