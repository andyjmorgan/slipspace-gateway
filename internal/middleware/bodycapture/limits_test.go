package bodycapture

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

// testLimits keeps the caps small so boundary tests stay cheap. The
// production defaults are exercised through the binary in
// test/e2e/errors/body_limit_test.go.
var testLimits = Limits{MaxBodyBytes: 4096, MaxInFlightBytes: 8192}

// chunked hides the reader's concrete type so httptest.NewRequest cannot
// infer a Content-Length, matching a chunked upload.
type chunked struct{ io.Reader }

func TestHTTPHandler_BodyCapBoundary(t *testing.T) {
	limit := int(testLimits.MaxBodyBytes)
	cases := []struct {
		name    string
		size    int
		chunked bool
		want    int
	}{
		{"just under", limit - 1, false, http.StatusOK},
		{"at cap", limit, false, http.StatusOK},
		{"just over", limit + 1, false, http.StatusRequestEntityTooLarge},
		{"chunked just under", limit - 1, true, http.StatusOK},
		{"chunked at cap", limit, true, http.StatusOK},
		{"chunked just over", limit + 1, true, http.StatusRequestEntityTooLarge},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sent := bytes.Repeat([]byte("a"), tc.size)
			var body io.Reader = bytes.NewReader(sent)
			if tc.chunked {
				body = chunked{body}
			}
			var got []byte
			h := HTTPHandler(kindFromValue(KindPassthrough, true), nil, testLimits,
				http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got, _ = io.ReadAll(r.Body) }))
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/", body))

			if rec.Code != tc.want {
				t.Fatalf("status = %d want %d", rec.Code, tc.want)
			}
			if tc.want == http.StatusOK && !bytes.Equal(got, sent) {
				t.Fatalf("forwarded %d bytes, want the %d sent", len(got), len(sent))
			}
			if tc.want != http.StatusOK && got != nil {
				t.Fatal("next must not run for a rejected body")
			}
		})
	}
}

// TestHTTPHandler_InFlightBudget holds two requests at the cap open, which
// spends the whole budget, and proves a third is refused, a bodyless request
// still passes, and capacity returns when the first two finish.
func TestHTTPHandler_InFlightBudget(t *testing.T) {
	entered := make(chan struct{}, 2)
	release := make(chan struct{})
	h := HTTPHandler(kindFromValue(KindPassthrough, true), nil, testLimits,
		http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Hold") != "" {
				entered <- struct{}{}
				<-release
			}
		}))
	full := bytes.Repeat([]byte("a"), int(testLimits.MaxBodyBytes))
	do := func(body []byte, hold string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body))
		req.Header.Set("Hold", hold)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	done := make(chan struct{}, 2)
	for range 2 {
		go func() { do(full, "yes"); done <- struct{}{} }()
	}
	<-entered
	<-entered

	rec := do([]byte("a"), "")
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status with budget spent = %d want 503", rec.Code)
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Error("503 must carry Retry-After")
	}
	assertErrorBody(t, rec.Result().Body, "too many request bytes in flight")
	if rec := do(nil, ""); rec.Code != http.StatusOK {
		t.Errorf("bodyless request status = %d want 200", rec.Code)
	}

	close(release)
	<-done
	<-done
	if rec := do(full, ""); rec.Code != http.StatusOK {
		t.Fatalf("status after release = %d want 200", rec.Code)
	}
}

// TestHTTPHandler_ChunkedReservationShrinks proves a small chunked request
// gives back the part of its worst-case reservation it did not use: with one
// open, a budget of two caps still admits a request at the cap.
func TestHTTPHandler_ChunkedReservationShrinks(t *testing.T) {
	limits := Limits{MaxBodyBytes: 100, MaxInFlightBytes: 101}
	var h http.Handler
	inner := 0
	h = HTTPHandler(kindFromValue(KindPassthrough, true), nil, limits,
		http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Outer") == "" {
				return
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(make([]byte, 100))))
			inner = rec.Code
		}))
	req := httptest.NewRequest(http.MethodPost, "/", chunked{bytes.NewReader([]byte("a"))})
	req.Header.Set("Outer", "yes")
	h.ServeHTTP(httptest.NewRecorder(), req)
	if inner != http.StatusOK {
		t.Fatalf("nested request status = %d want 200", inner)
	}
}

func TestHTTPHandler_InvalidLimitsPanics(t *testing.T) {
	for _, limits := range []Limits{{}, {MaxBodyBytes: 2, MaxInFlightBytes: 1}} {
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("limits %+v: expected panic", limits)
				}
			}()
			HTTPHandler(kindFromValue(KindChat, true), nil, limits, http.NotFoundHandler())
		}()
	}
}
