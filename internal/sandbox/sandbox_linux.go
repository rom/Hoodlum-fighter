//go:build linux

package sandbox

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

var errCgo = errors.New("binary built with cgo: per-thread security attributes cannot be applied; " +
	"rebuild with CGO_ENABLED=0 or start with -sandbox=false")

// Apply confines the process according to opts.
func Apply(opts Options) (Report, error) {
	var rep Report
	log := opts.Log
	if log == nil {
		log = slog.Default()
	}
	soft := func(what string, err error) error {
		if opts.Strict {
			return fmt.Errorf("%s: %w", what, err)
		}
		log.Warn("sandbox: mechanism not applied", "mechanism", what, "err", err)
		return nil
	}

	// Resolve paths while everything is still visible.
	ro := resolvePaths(opts.ReadOnly)
	rw := resolvePaths(opts.ReadWrite)

	// Build the Landlock ruleset while still privileged (see prepareLandlock).
	llFD, llABI := -1, 0
	if opts.Landlock {
		fd, abi, err := prepareLandlock(ro, rw, opts.BindPorts, log)
		if err != nil {
			if err := soft("landlock", err); err != nil {
				return rep, err
			}
		} else {
			llFD, llABI = fd, abi
		}
	}
	defer func() {
		if llFD >= 0 {
			unix.Close(llFD)
		}
	}()

	if os.Geteuid() == 0 {
		if opts.User != "" {
			if err := switchUser(opts.User, opts.Group); err != nil {
				return rep, fmt.Errorf("switching to user %q: %w", opts.User, err)
			}
			rep.UserSwitched = true
		} else if !opts.AllowRoot {
			return rep, errors.New("refusing to run as root without sandbox.user (set sandbox.user or -sandbox-user)")
		}
	}

	_ = unix.Setrlimit(unix.RLIMIT_CORE, &unix.Rlimit{Cur: 0, Max: 0})
	_ = unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0) // process wide

	if opts.NoNewPrivs || opts.Landlock || opts.Seccomp {
		if _, _, e := syscall.AllThreadsSyscall6(unix.SYS_PRCTL, unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0, 0); e != 0 {
			if e == syscall.ENOTSUP {
				return rep, errCgo
			}
			return rep, fmt.Errorf("PR_SET_NO_NEW_PRIVS: %w", e)
		}
		rep.NoNewPrivs = true
	}

	if llFD >= 0 {
		fd := llFD
		llFD = -1 // restrictLandlock closes it
		if err := restrictLandlock(fd); err != nil {
			if err := soft("landlock", err); err != nil {
				return rep, err
			}
		} else {
			rep.LandlockABI = llABI
		}
	}

	if opts.DropCaps {
		if err := dropCapabilities(); err != nil {
			if err := soft("capabilities", err); err != nil {
				return rep, err
			}
		} else {
			rep.CapsDropped = true
		}
	}

	if opts.Seccomp {
		if err := applySeccomp(); err != nil {
			if err := soft("seccomp", err); err != nil {
				return rep, err
			}
		} else {
			rep.Seccomp = true
		}
	}
	return rep, nil
}

// resolvePaths returns absolute, existing paths and adds the targets of
// symlinks, because Landlock checks the resolved path.
func resolvePaths(in []string) []string {
	seen := map[string]bool{}
	var out []string
	add := func(p string) {
		if p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	for _, p := range in {
		if p == "" {
			continue
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			continue
		}
		if _, err := os.Stat(abs); err != nil {
			continue
		}
		add(abs)
		if real, err := filepath.EvalSymlinks(abs); err == nil {
			add(real)
		}
	}
	return out
}

func switchUser(name, group string) error {
	u, err := user.Lookup(name)
	if err != nil {
		return err
	}
	uid, err := strconv.Atoi(u.Uid)
	if err != nil {
		return err
	}
	gid, err := strconv.Atoi(u.Gid)
	if err != nil {
		return err
	}
	if group != "" {
		g, err := user.LookupGroup(group)
		if err != nil {
			return err
		}
		if gid, err = strconv.Atoi(g.Gid); err != nil {
			return err
		}
	}
	if uid == 0 {
		return errors.New("sandbox user must not be root")
	}
	// Supplementary groups first, then gid, then uid (setuid last: it
	// removes the right to change the others). The syscall package applies
	// these to all threads.
	if err := syscall.Setgroups([]int{gid}); err != nil {
		return fmt.Errorf("setgroups: %w", err)
	}
	if err := syscall.Setresgid(gid, gid, gid); err != nil {
		return fmt.Errorf("setresgid: %w", err)
	}
	if err := syscall.Setresuid(uid, uid, uid); err != nil {
		return fmt.Errorf("setresuid: %w", err)
	}
	if os.Geteuid() == 0 || os.Getegid() == 0 && gid != 0 {
		return errors.New("privileges were not dropped")
	}
	return nil
}

// dropCapabilities clears the bounding set (while CAP_SETPCAP is still
// held), the ambient set and all three capability sets on every thread.
func dropCapabilities() error {
	for c := 0; c <= 63; c++ {
		_, _, e := syscall.AllThreadsSyscall6(unix.SYS_PRCTL, unix.PR_CAPBSET_DROP, uintptr(c), 0, 0, 0, 0)
		if e == syscall.EINVAL {
			break // beyond the kernel's last capability
		}
		// EPERM: no CAP_SETPCAP (not root); the bounding set then stays,
		// which is harmless with no_new_privs and empty permitted set.
	}
	if _, _, e := syscall.AllThreadsSyscall6(unix.SYS_PRCTL, unix.PR_CAP_AMBIENT, unix.PR_CAP_AMBIENT_CLEAR_ALL, 0, 0, 0, 0); e != 0 && e != syscall.EINVAL {
		return fmt.Errorf("clearing ambient capabilities: %w", e)
	}
	hdr := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	var data [2]unix.CapUserData
	if _, _, e := syscall.AllThreadsSyscall(unix.SYS_CAPSET, uintptr(unsafe.Pointer(&hdr)), uintptr(unsafe.Pointer(&data[0])), 0); e != 0 {
		if e == syscall.ENOTSUP {
			return errCgo
		}
		return fmt.Errorf("capset: %w", e)
	}
	return nil
}
