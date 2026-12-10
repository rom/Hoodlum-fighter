//go:build !linux

package sandbox

// Apply is a no-op outside Linux.
func Apply(opts Options) (Report, error) {
	if opts.Log != nil {
		opts.Log.Warn("sandbox: not supported on this operating system")
	}
	return Report{}, nil
}

// LandlockABI is always 0 outside Linux.
func LandlockABI() int { return 0 }
