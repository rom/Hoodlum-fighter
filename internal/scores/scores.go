// Package scores keeps the top-N high score tables, one per difficulty,
// in a JSON file that is replaced atomically on every change.
package scores

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// Entry is one high score.
type Entry struct {
	Name       string    `json:"name"`
	Score      int       `json:"score"`
	Level      int       `json:"level"`
	Fighter    string    `json:"fighter"`
	MaxCombo   int       `json:"maxCombo"`
	Cleared    bool      `json:"cleared"`
	Difficulty string    `json:"difficulty"`
	Date       time.Time `json:"date"`
}

type file struct {
	Version int                `json:"version"`
	Tables  map[string][]Entry `json:"tables"`
}

// Store is safe for concurrent use.
type Store struct {
	path  string
	size  int
	diffs []string

	mu     sync.RWMutex
	tables map[string][]Entry
}

// Open loads path (a missing file is an empty store). size is the number
// of entries per table, difficulties the valid table names.
func Open(path string, size int, difficulties []string) (*Store, error) {
	s := &Store{path: path, size: size, diffs: difficulties, tables: map[string][]Entry{}}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var f file
	if err := json.Unmarshal(b, &f); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	for _, d := range difficulties {
		t := f.Tables[d]
		sortEntries(t)
		if len(t) > size {
			t = t[:size]
		}
		s.tables[d] = t
	}
	return s, nil
}

func sortEntries(t []Entry) {
	sort.SliceStable(t, func(i, j int) bool {
		if t[i].Score != t[j].Score {
			return t[i].Score > t[j].Score
		}
		return t[i].Date.Before(t[j].Date) // earlier wins ties
	})
}

// Qualifies reports whether score would enter the table of difficulty.
func (s *Store) Qualifies(difficulty string, score int) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	t := s.tables[difficulty]
	return score > 0 && (len(t) < s.size || score > t[len(t)-1].Score)
}

// Add inserts e and returns its 1-based rank, or 0 if it did not qualify.
func (s *Store) Add(e Entry) (int, error) {
	if !s.valid(e.Difficulty) {
		return 0, fmt.Errorf("unknown difficulty %q", e.Difficulty)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	t := append(append([]Entry{}, s.tables[e.Difficulty]...), e)
	sortEntries(t)
	rank := 0
	for i := range t {
		if t[i] == e {
			rank = i + 1
			break
		}
	}
	if rank == 0 || rank > s.size {
		return 0, nil
	}
	if len(t) > s.size {
		t = t[:s.size]
	}
	old := s.tables[e.Difficulty]
	s.tables[e.Difficulty] = t
	if err := s.saveLocked(); err != nil {
		s.tables[e.Difficulty] = old
		return 0, err
	}
	return rank, nil
}

// Table returns a copy of one table.
func (s *Store) Table(difficulty string) []Entry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return append([]Entry{}, s.tables[difficulty]...)
}

// Tables returns copies of all tables.
func (s *Store) Tables() map[string][]Entry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string][]Entry, len(s.diffs))
	for _, d := range s.diffs {
		out[d] = append([]Entry{}, s.tables[d]...)
	}
	return out
}

// All returns every entry of every table, best first.
func (s *Store) All() []Entry {
	s.mu.RLock()
	var all []Entry
	for _, d := range s.diffs {
		all = append(all, s.tables[d]...)
	}
	s.mu.RUnlock()
	sortEntries(all)
	return all
}

func (s *Store) valid(d string) bool {
	for _, x := range s.diffs {
		if x == d {
			return true
		}
	}
	return false
}

func (s *Store) saveLocked() error {
	b, err := json.MarshalIndent(file{Version: 1, Tables: s.tables}, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(s.path)
	tmp, err := os.CreateTemp(dir, ".scores-*.tmp")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name) // no-op after a successful rename
	if _, err := tmp.Write(append(b, '\n')); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(name, 0o600); err != nil {
		return err
	}
	return os.Rename(name, s.path)
}
