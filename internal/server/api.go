package server

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/rom/hoodlum-fighter/internal/config"
	"github.com/rom/hoodlum-fighter/internal/scores"
)

var randRead = rand.Read

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// decode reads a size limited JSON body, rejecting unknown fields.
func (s *Server) decode(w http.ResponseWriter, r *http.Request, v any) bool {
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		writeError(w, http.StatusUnsupportedMediaType, "want application/json")
		return false
	}
	// Browsers always send Origin on cross-origin POSTs; refuse them
	// (defence in depth: the API has no cookies, so CSRF gains nothing).
	if o := r.Header.Get("Origin"); o != "" && !sameOrigin(o, r) {
		writeError(w, http.StatusForbidden, "cross-origin request")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, s.cfg.Limits.MaxBodyBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeError(w, http.StatusRequestEntityTooLarge, "body too large")
		} else {
			writeError(w, http.StatusBadRequest, "malformed JSON")
		}
		return false
	}
	if _, err := dec.Token(); err != io.EOF {
		writeError(w, http.StatusBadRequest, "trailing data")
		return false
	}
	return true
}

func sameOrigin(origin string, r *http.Request) bool {
	i := strings.Index(origin, "://")
	if i < 0 {
		return false
	}
	return strings.EqualFold(origin[i+3:], r.Host)
}

type clientConfig struct {
	Title             string   `json:"title"`
	Version           string   `json:"version"`
	Difficulties      []string `json:"difficulties"`
	DefaultDifficulty string   `json:"defaultDifficulty"`
	Levels            int      `json:"levels"`
	ScoresPerTable    int      `json:"scoresPerTable"`
	MaxNameLength     int      `json:"maxNameLength"`
	AllowLevelSelect  bool     `json:"allowLevelSelect"`
	Continues         int      `json:"continues"`
	RoundsToWin       int      `json:"roundsToWin"`
	RoundTime         int      `json:"roundTime"`
	TouchControls     string   `json:"touchControls"`
	Theme             string   `json:"theme"`
	Graphics          string   `json:"graphics"`
	Music             bool     `json:"music"`
	Announcer         bool     `json:"announcer"`
	RunTokenTTL       int      `json:"runTokenTTLSeconds"`
}

func (s *Server) apiConfig(w http.ResponseWriter, r *http.Request) {
	g := s.cfg.Game
	writeJSON(w, http.StatusOK, clientConfig{
		Title: g.Title, Version: Version, Difficulties: config.Difficulties,
		DefaultDifficulty: g.DefaultDifficulty, Levels: config.LevelCount,
		ScoresPerTable: g.ScoresPerTable, MaxNameLength: g.MaxNameLength,
		AllowLevelSelect: g.AllowLevelSelect, Continues: g.Continues,
		RoundsToWin: g.RoundsToWin, RoundTime: g.RoundTime,
		TouchControls: g.TouchControls, Theme: g.Theme, Graphics: g.Graphics, Music: g.Music, Announcer: g.Announcer,
		RunTokenTTL: int(g.RunTokenTTL.Seconds()),
	})
}

func difficultyIndex(d string) int {
	for i, x := range config.Difficulties {
		if x == d {
			return i
		}
	}
	return -1
}

func (s *Server) apiRun(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Difficulty string `json:"difficulty"`
		Level      int    `json:"level"`
	}
	if !s.decode(w, r, &req) {
		return
	}
	d := difficultyIndex(req.Difficulty)
	if d < 0 {
		writeError(w, http.StatusBadRequest, "unknown difficulty")
		return
	}
	if req.Level < 1 || req.Level > config.LevelCount || (!s.cfg.Game.AllowLevelSelect && req.Level != 1) {
		writeError(w, http.StatusBadRequest, "invalid start level")
		return
	}
	tok, err := s.tokens.Issue(d, req.Level)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "token")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"token": tok})
}

type scoresResponse struct {
	Difficulty string         `json:"difficulty"`
	Size       int            `json:"size"`
	Entries    []scores.Entry `json:"entries"`
}

func (s *Server) apiScores(w http.ResponseWriter, r *http.Request) {
	d := r.URL.Query().Get("difficulty")
	switch {
	case d == "" || d == "all":
		all := s.store.All()
		if len(all) > s.cfg.Game.ScoresPerTable {
			all = all[:s.cfg.Game.ScoresPerTable]
		}
		writeJSON(w, http.StatusOK, scoresResponse{Difficulty: "all", Size: s.cfg.Game.ScoresPerTable, Entries: nonNil(all)})
	case difficultyIndex(d) >= 0:
		writeJSON(w, http.StatusOK, scoresResponse{Difficulty: d, Size: s.cfg.Game.ScoresPerTable, Entries: nonNil(s.store.Table(d))})
	default:
		writeError(w, http.StatusBadRequest, "unknown difficulty")
	}
}

func nonNil(e []scores.Entry) []scores.Entry {
	if e == nil {
		return []scores.Entry{}
	}
	return e
}

type submitRequest struct {
	Token      string `json:"token"`
	Name       string `json:"name"`
	Score      int    `json:"score"`
	Level      int    `json:"level"`
	Fighter    string `json:"fighter"`
	MaxCombo   int    `json:"maxCombo"`
	Cleared    bool   `json:"cleared"`
	Difficulty string `json:"difficulty"`
}

type submitResponse struct {
	Rank       int            `json:"rank"`
	Qualified  bool           `json:"qualified"`
	Difficulty string         `json:"difficulty"`
	Entries    []scores.Entry `json:"entries"`
}

func (s *Server) apiSubmit(w http.ResponseWriter, r *http.Request) {
	if !s.scoreRL.Allow(s.clientIP(r)) {
		w.Header().Set("Retry-After", "30")
		writeError(w, http.StatusTooManyRequests, "too many submissions")
		return
	}
	var req submitRequest
	if !s.decode(w, r, &req) {
		return
	}
	ti, err := s.tokens.Parse(req.Token)
	if err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	d := difficultyIndex(req.Difficulty)
	if d < 0 || d != ti.difficulty {
		writeError(w, http.StatusBadRequest, "difficulty does not match the run")
		return
	}
	elapsed := time.Since(ti.start)
	maxScore := int(elapsed.Seconds()*float64(s.cfg.Game.MaxScorePerSecond)) + 5000
	switch {
	case req.Score < 0 || req.Score > 100_000_000:
		writeError(w, http.StatusBadRequest, "invalid score")
		return
	case req.Score > maxScore:
		writeError(w, http.StatusUnprocessableEntity, "score is not plausible for the play time")
		return
	case req.Level < ti.level || req.Level > config.LevelCount:
		writeError(w, http.StatusBadRequest, "invalid level")
		return
	case req.MaxCombo < 0 || req.MaxCombo > 999 || !validFighter(req.Fighter):
		writeError(w, http.StatusBadRequest, "invalid statistics")
		return
	case req.Cleared && req.Level != config.LevelCount:
		writeError(w, http.StatusBadRequest, "invalid level")
		return
	}
	name, ok := cleanName(req.Name, s.cfg.Game.MaxNameLength)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid name")
		return
	}
	if err := s.tokens.Consume(ti); err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	resp := submitResponse{Difficulty: req.Difficulty}
	if s.store.Qualifies(req.Difficulty, req.Score) {
		rank, err := s.store.Add(scores.Entry{
			Name: name, Score: req.Score, Level: req.Level, Fighter: req.Fighter, MaxCombo: req.MaxCombo, Cleared: req.Cleared,
			Difficulty: req.Difficulty, Date: time.Now().UTC().Truncate(time.Second),
		})
		if err != nil {
			s.log.Error("saving high score", "err", err)
			writeError(w, http.StatusInternalServerError, "could not save the score")
			return
		}
		resp.Rank, resp.Qualified = rank, rank > 0
		if rank > 0 {
			s.log.Info("new high score", "name", name, "score", req.Score, "difficulty", req.Difficulty, "rank", rank)
		}
	}
	resp.Entries = nonNil(s.store.Table(req.Difficulty))
	writeJSON(w, http.StatusOK, resp)
}

// cleanName keeps letters, digits, marks and a few punctuation characters,
// collapses spaces and limits the length (in characters).
func cleanName(in string, max int) (string, bool) {
	var b strings.Builder
	space := false
	n := 0
	for _, r := range strings.TrimSpace(in) {
		switch {
		case unicode.IsSpace(r):
			space = true
			continue
		case unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.Is(unicode.Mn, r) || strings.ContainsRune("-_.'!", r):
		default:
			continue
		}
		if n >= max {
			break
		}
		if space && b.Len() > 0 {
			b.WriteRune(' ')
			n++
			if n >= max {
				break
			}
		}
		space = false
		b.WriteRune(r)
		n++
	}
	out := strings.TrimSpace(b.String())
	return out, out != ""
}

// Fighters are the ids of the client's roster (web/js/fighters.js; a test
// keeps both in step).
var Fighters = []string{
	"rico", "brick", "vex", "jahru", "kenzo", "morrow", "volt", "rosa",
	"jett", "lin", "ivo", "delgado", "nova", "hook", "santos", "tamsin",
	"sal", "viper", "warden", "kain",
}

func validFighter(id string) bool {
	for _, f := range Fighters {
		if f == id {
			return true
		}
	}
	return false
}
