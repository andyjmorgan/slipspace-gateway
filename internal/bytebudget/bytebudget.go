// Package bytebudget provides a non-blocking counter that bounds how many
// bytes a component may hold in memory at once. The request path and the
// record queues use it: each holds whole request bodies, so a limit on the
// number of requests or records alone does not bound memory.
package bytebudget

import "sync/atomic"

// Budget is a fixed pool of bytes shared by concurrent holders. Construct it
// with New. All methods are safe for concurrent use and never block.
type Budget struct {
	// limit is the pool size, fixed at construction.
	limit int64
	// used is the sum of all outstanding reservations.
	used atomic.Int64
}

// New returns a Budget of limit bytes.
func New(limit int64) *Budget {
	return &Budget{limit: limit}
}

// TryAcquire reserves n bytes and reports whether they fitted. A refused call
// reserves nothing, so it never causes another caller to be refused.
func (b *Budget) TryAcquire(n int64) bool {
	for {
		used := b.used.Load()
		if n > b.limit-used {
			return false
		}
		if b.used.CompareAndSwap(used, used+n) {
			return true
		}
	}
}

// Release returns n previously acquired bytes to the pool.
func (b *Budget) Release(n int64) {
	b.used.Add(-n)
}

// Used returns the bytes currently reserved.
func (b *Budget) Used() int64 {
	return b.used.Load()
}
