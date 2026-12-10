//go:build linux

package sandbox

import (
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

// Landlock UAPI constants (include/uapi/linux/landlock.h), defined here so
// the code does not depend on a particular x/sys version.
const (
	llCreateRulesetVersion = 1 << 0

	llRulePathBeneath = 1
	llRuleNetPort     = 2

	llFSExecute    = 1 << 0
	llFSWriteFile  = 1 << 1
	llFSReadFile   = 1 << 2
	llFSReadDir    = 1 << 3
	llFSRemoveDir  = 1 << 4
	llFSRemoveFile = 1 << 5
	llFSMakeChar   = 1 << 6
	llFSMakeDir    = 1 << 7
	llFSMakeReg    = 1 << 8
	llFSMakeSock   = 1 << 9
	llFSMakeFifo   = 1 << 10
	llFSMakeBlock  = 1 << 11
	llFSMakeSym    = 1 << 12
	llFSRefer      = 1 << 13 // ABI 2
	llFSTruncate   = 1 << 14 // ABI 3
	llFSIoctlDev   = 1 << 15 // ABI 5

	llNetBindTCP    = 1 << 0 // ABI 4
	llNetConnectTCP = 1 << 1 // ABI 4

	llScopeAbstractUnix = 1 << 0 // ABI 6
	llScopeSignal       = 1 << 1 // ABI 6
)

// LandlockABI returns the kernel's Landlock ABI version (0 = unsupported).
func LandlockABI() int {
	r, _, e := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, 0, 0, llCreateRulesetVersion)
	if e != 0 {
		return 0
	}
	return int(r)
}

func handledFS(abi int) uint64 {
	m := uint64(llFSExecute | llFSWriteFile | llFSReadFile | llFSReadDir | llFSRemoveDir |
		llFSRemoveFile | llFSMakeChar | llFSMakeDir | llFSMakeReg | llFSMakeSock |
		llFSMakeFifo | llFSMakeBlock | llFSMakeSym)
	if abi >= 2 {
		m |= llFSRefer
	}
	if abi >= 3 {
		m |= llFSTruncate
	}
	if abi >= 5 {
		m |= llFSIoctlDev
	}
	return m
}

// Rights that apply to files (as opposed to directories).
const fileRights = llFSExecute | llFSWriteFile | llFSReadFile | llFSTruncate | llFSIoctlDev

// prepareLandlock builds the ruleset. It runs before the privilege drop, so
// that paths whose parents the unprivileged user cannot search still get
// their rules; restrictLandlock applies it afterwards.
func prepareLandlock(ro, rw []string, ports []int, log *slog.Logger) (fd int, abi int, err error) {
	fd, abi, err = buildRuleset(ro, rw, ports)
	if err == nil {
		log.Debug("landlock ruleset prepared", "abi", abi, "ro", ro, "rw", rw, "ports", ports)
	}
	return fd, abi, err
}

func restrictLandlock(fd int) error {
	defer unix.Close(fd)
	if _, _, e := syscall.AllThreadsSyscall(unix.SYS_LANDLOCK_RESTRICT_SELF, uintptr(fd), 0, 0); e != 0 {
		if e == syscall.ENOTSUP {
			return errCgo
		}
		return fmt.Errorf("landlock_restrict_self: %w", e)
	}
	return nil
}

func buildRuleset(ro, rw []string, ports []int) (int, int, error) {
	abi := LandlockABI()
	if abi < 1 {
		return -1, 0, errors.New("landlock is not supported by this kernel (or disabled)")
	}
	fs := handledFS(abi)

	// struct landlock_ruleset_attr grows with the ABI: pass only what the
	// kernel understands.
	var attr [3]uint64
	attr[0] = fs
	size := 8
	if abi >= 4 {
		attr[1] = llNetBindTCP | llNetConnectTCP
		size = 16
	}
	if abi >= 6 {
		attr[2] = llScopeAbstractUnix | llScopeSignal
		size = 24
	}
	rfd, _, e := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, uintptr(unsafe.Pointer(&attr[0])), uintptr(size), 0)
	if e != 0 {
		return -1, 0, fmt.Errorf("landlock_create_ruleset: %w", e)
	}
	fail := func(err error) (int, int, error) { unix.Close(int(rfd)); return -1, 0, err }

	read := uint64(llFSReadFile | llFSReadDir)
	write := read | llFSWriteFile | llFSRemoveFile | llFSRemoveDir | llFSMakeReg | llFSMakeDir
	if abi >= 3 {
		write |= llFSTruncate
	}
	for _, p := range ro {
		if err := addPathRule(int(rfd), p, read&fs); err != nil {
			return fail(err)
		}
	}
	for _, p := range rw {
		if err := addPathRule(int(rfd), p, write&fs); err != nil {
			return fail(err)
		}
	}
	if abi >= 4 {
		for _, port := range ports {
			var buf [16]byte // struct landlock_net_port_attr
			binary.NativeEndian.PutUint64(buf[0:], llNetBindTCP)
			binary.NativeEndian.PutUint64(buf[8:], uint64(port))
			if _, _, e := unix.Syscall6(unix.SYS_LANDLOCK_ADD_RULE, rfd, llRuleNetPort, uintptr(unsafe.Pointer(&buf[0])), 0, 0, 0); e != 0 {
				return fail(fmt.Errorf("landlock net rule for port %d: %w", port, e))
			}
		}
	}
	return int(rfd), abi, nil
}

func addPathRule(rulesetFD int, path string, access uint64) error {
	fd, err := unix.Open(path, unix.O_PATH|unix.O_CLOEXEC, 0)
	if err != nil {
		return fmt.Errorf("landlock: open %s: %w", path, err)
	}
	defer unix.Close(fd)
	if st, err := os.Stat(path); err == nil && !st.IsDir() {
		access &= fileRights
	}
	var buf [12]byte // packed struct landlock_path_beneath_attr
	binary.NativeEndian.PutUint64(buf[0:], access)
	binary.NativeEndian.PutUint32(buf[8:], uint32(int32(fd)))
	if _, _, e := unix.Syscall6(unix.SYS_LANDLOCK_ADD_RULE, uintptr(rulesetFD), llRulePathBeneath, uintptr(unsafe.Pointer(&buf[0])), 0, 0, 0); e != 0 {
		return fmt.Errorf("landlock_add_rule %s: %w", path, e)
	}
	return nil
}
