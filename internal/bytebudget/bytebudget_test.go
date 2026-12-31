package bytebudget

import (
	"sync"
	"sync/atomic"
	"testing"
)

func TestBudget_AcquireRelease(t *testing.T) {
	b := New(10)
	if !b.TryAcquire(10) {
		t.Fatal("exactly the limit must fit")
	}
	if b.TryAcquire(1) {
		t.Fatal("one byte over the limit must be refused")
	}
	if got := b.Used(); got != 10 {
		t.Fatalf("refused acquire changed Used: got %d want 10", got)
	}
	b.Release(4)
	if !b.TryAcquire(4) {
		t.Fatal("released bytes must be reusable")
	}
}

func TestBudget_ConcurrentNeverExceedsLimit(t *testing.T) {
	const limit, size = 100, 30
	b := New(limit)
	var granted atomic.Int64
	var wg sync.WaitGroup
	for range 64 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if b.TryAcquire(size) {
				granted.Add(1)
			}
		}()
	}
	wg.Wait()
	if got := granted.Load(); got != limit/size {
		t.Fatalf("granted %d reservations, want %d", got, limit/size)
	}
}
