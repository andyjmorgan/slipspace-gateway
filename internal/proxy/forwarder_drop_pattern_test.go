package proxy

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestForward_DropHeaderPatternStripsPrefixFamily proves a trailing-"*"
// DropHeaders entry strips every inbound header with that prefix,
// case-insensitively, while exact entries and unrelated headers behave as
// before and OutgoingHeaders still wins over the drop. This is the shape of
// the 2026-12-07 fix: Cloudflare's tunnel stamps Cf-* edge headers that
// chatgpt.com's own Cloudflare zone answers with a 403 block page.
func TestForward_DropHeaderPatternStripsPrefixFamily(t *testing.T) {
	var captured http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		captured = r.Header.Clone()
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(upstream.Close)

	f := New(Options{})
	req := httptest.NewRequest(http.MethodPost, "http://gateway.local/v1/responses", strings.NewReader("{}"))
	req.Header.Set("Cf-Connecting-Ip", "203.0.113.7")
	req.Header.Set("Cf-Visitor", `{"scheme":"https"}`)
	req.Header.Set("Cf-Warp-Tag-Id", "tag")
	req.Header.Set("Cdn-Loop", "cloudflare; loops=1")
	req.Header.Set("Cfg-Unrelated", "keep")
	req.Header.Set("Chatgpt-Account-Id", "acct")

	dest := newDestination(t, upstream.URL+"/backend-api/codex/responses")
	dest.DropHeaders = []string{"cf-*", "Cdn-Loop"}
	dest.OutgoingHeaders = http.Header{"Cf-Ray": {"configured"}}
	if _, err := f.Forward(context.Background(), httptest.NewRecorder(), req, dest); err != nil {
		t.Fatalf("Forward: %v", err)
	}
	if captured == nil {
		t.Fatal("upstream never received the request")
	}
	for _, name := range []string{"Cf-Connecting-Ip", "Cf-Visitor", "Cf-Warp-Tag-Id", "Cdn-Loop"} {
		if got := captured.Get(name); got != "" {
			t.Errorf("%s reached upstream (%q)", name, got)
		}
	}
	for name, want := range map[string]string{"Cfg-Unrelated": "keep", "Chatgpt-Account-Id": "acct", "Cf-Ray": "configured"} {
		if got := captured.Get(name); got != want {
			t.Errorf("%s = %q upstream, want %q", name, got, want)
		}
	}
}
