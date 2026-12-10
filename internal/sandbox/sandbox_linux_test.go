//go:build linux

package sandbox

import (
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// The sandbox cannot be undone, so it is tested in a child process: the
// test binary runs itself with HOODLUM_SANDBOX_CHILD set, applies the
// sandbox, probes it and prints one line per check.
const childEnv = "HOODLUM_SANDBOX_CHILD"

func TestMain(m *testing.M) {
	if dir := os.Getenv(childEnv); dir != "" {
		os.Exit(child(dir))
	}
	os.Exit(m.Run())
}

func child(dir string) int {
	ro := filepath.Join(dir, "ro")
	rw := filepath.Join(dir, "rw")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Println("listen", err)
		return 2
	}
	defer ln.Close()
	rep, err := Apply(Options{
		AllowRoot:  true,
		NoNewPrivs: true, Landlock: true, Seccomp: true, DropCaps: true,
		ReadOnly:  []string{ro},
		ReadWrite: []string{rw},
		Log:       slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		fmt.Println("apply", err)
		return 2
	}
	fmt.Printf("report landlock=%d seccomp=%v nnp=%v\n", rep.LandlockABI, rep.Seccomp, rep.NoNewPrivs)

	// execve is denied by seccomp.
	err = syscall.Exec("/bin/true", []string{"true"}, nil)
	fmt.Println("exec", errors.Is(err, syscall.EPERM) || errors.Is(err, syscall.EACCES))

	_, err = os.ReadFile(filepath.Join(ro, "f"))
	fmt.Println("read-ro", err == nil)
	err = os.WriteFile(filepath.Join(ro, "f"), []byte("x"), 0o600)
	fmt.Println("write-ro-denied", err != nil)
	err = os.WriteFile(filepath.Join(rw, "g"), []byte("x"), 0o600)
	fmt.Println("write-rw", err == nil)
	_, err = os.ReadFile("/etc/hostname")
	fmt.Println("read-outside-denied", err != nil)

	// Outgoing TCP connections are denied by Landlock (ABI >= 4).
	if rep.LandlockABI >= 4 {
		c, err := net.Dial("tcp", ln.Addr().String())
		if err == nil {
			c.Close()
		}
		fmt.Println("connect-denied", err != nil)
	} else {
		fmt.Println("connect-denied", true)
	}
	return 0
}

func TestSandboxChild(t *testing.T) {
	if LandlockABI() == 0 {
		t.Skip("kernel has no Landlock")
	}
	dir := t.TempDir()
	for _, d := range []string{"ro", "rw"} {
		if err := os.Mkdir(filepath.Join(dir, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "ro", "f"), []byte("data"), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	cmd.Env = append(os.Environ(), childEnv+"="+dir)
	out, err := cmd.CombinedOutput()
	if err != nil && strings.Contains(string(out), "built with cgo") {
		t.Skip("test binary built with cgo; run with CGO_ENABLED=0")
	}
	if err != nil {
		t.Fatalf("child failed: %v\n%s", err, out)
	}
	got := map[string]string{}
	for _, l := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if k, v, ok := strings.Cut(l, " "); ok {
			got[k] = v
		}
	}
	t.Logf("%s", out)
	for _, k := range []string{"exec", "read-ro", "write-ro-denied", "write-rw", "read-outside-denied", "connect-denied"} {
		if got[k] != "true" {
			t.Errorf("%s: got %q", k, got[k])
		}
	}
}
