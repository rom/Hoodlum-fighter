// Package sandbox confines the running server process on Linux.
//
// It is applied once, after every listening socket is open and every file
// needed later has been located. In order:
//
//  1. drop to an unprivileged user and group (only when started as root);
//  2. RLIMIT_CORE=0 and PR_SET_DUMPABLE=0: no core dumps, no ptrace attach;
//  3. PR_SET_NO_NEW_PRIVS on every thread;
//  4. Landlock: file system access limited to explicit read-only and
//     read-write paths, TCP bind limited to the server's own ports, TCP
//     connect denied, abstract unix sockets and signals scoped (as far as
//     the kernel's Landlock ABI allows);
//  5. all capabilities dropped (effective, permitted, inheritable, ambient
//     and, while still possible, the bounding set) on every thread;
//  6. a seccomp-bpf filter, synchronised to all threads, that rejects
//     system calls a game server never needs: execve, ptrace, mount, bpf,
//     module loading, kexec, namespaces, keyrings, ...
//
// The Go runtime is multi-threaded before main runs and most of these
// attributes are per thread, so the package uses syscall.AllThreadsSyscall
// (which needs CGO_ENABLED=0) and SECCOMP_FILTER_FLAG_TSYNC.
package sandbox

import "log/slog"

// Options selects what to apply.
type Options struct {
	// User and Group to switch to when running as root ("" keeps root,
	// which is refused unless AllowRoot is set).
	User, Group string
	AllowRoot   bool

	NoNewPrivs bool
	Landlock   bool
	Seccomp    bool
	DropCaps   bool

	// ReadOnly and ReadWrite are files or directories that stay
	// accessible under Landlock. Everything else is denied.
	ReadOnly  []string
	ReadWrite []string
	// BindPorts are the TCP ports the process may bind. Listeners that are
	// already open keep working either way.
	BindPorts []int

	// Strict turns "mechanism not available" warnings into errors.
	Strict bool

	Log *slog.Logger
}

// Report says what was actually applied.
type Report struct {
	UserSwitched bool
	NoNewPrivs   bool
	LandlockABI  int // 0 = not applied
	CapsDropped  bool
	Seccomp      bool
}
