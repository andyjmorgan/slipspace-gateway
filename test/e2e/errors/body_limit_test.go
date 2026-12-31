//go:build e2e

package errors_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/andyjmorgan/slipspace-gateway/internal/config"
	"github.com/andyjmorgan/slipspace-gateway/test/e2e/harness"
)

// responsesBody builds a valid /v1/responses request of exactly size bytes
// whose bulk is one inline base64 image, the shape Codex resends every turn.
func responsesBody(t *testing.T, size int) string {
	t.Helper()
	const head = `{"model":"gpt-4o","input":[{"type":"message","role":"user","content":[{"type":"input_image","image_url":"data:image/png;base64,`
	const tail = `"}]}]}`
	return head + strings.Repeat("A", size-len(head)-len(tail)) + tail
}

// TestErrors_BodyLimitDefaultBoundary sends bodies either side of the default
// cap through the real binary. The one that fits must reach the upstream
// byte-for-byte and arrive whole in the webhook record, which proves no later
// layer truncates or drops it.
func TestErrors_BodyLimitDefaultBoundary(t *testing.T) {
	t.Parallel()
	h := harness.New(t)
	h.StageMockResponse(harness.CannedResponse{
		Method: http.MethodPost,
		Path:   "/v1/responses",
		Body:   `{"id":"resp_big","object":"response","output":[]}`,
	})

	under := responsesBody(t, config.DefaultMaxRequestBodyBytes-1)
	resp := h.PostJSON("/v1/responses", under, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("just under the cap: status=%d want 200 body=%s", resp.StatusCode, resp.Body)
	}
	// Compared with != rather than printed: a diff would be 64 MiB of log.
	if got := h.LastCapturedRequest(); got == nil || got.Body != under {
		t.Error("upstream did not receive the request body intact")
	}
	env := h.ExpectEvent("gateway.request", 15*time.Second)
	if env.Record == nil || string(env.Record.Request.Body) != under {
		t.Error("webhook record does not carry the request body intact")
	}

	before := h.MockRequestCount()
	resp = h.PostJSON("/v1/responses", responsesBody(t, config.DefaultMaxRequestBodyBytes+1), nil)
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("just over the cap: status=%d want 413", resp.StatusCode)
	}
	if !strings.Contains(string(resp.Body), "body too large") {
		t.Errorf("413 body = %s", resp.Body)
	}
	if after := h.MockRequestCount(); after != before {
		t.Errorf("rejected request reached the upstream: count %d -> %d", before, after)
	}
}

// TestErrors_BodyLimitEnvOverride proves SLIPSPACE_MAX_REQUEST_BODY_BYTES
// moves the cap in the running binary.
func TestErrors_BodyLimitEnvOverride(t *testing.T) {
	t.Parallel()
	const limit = 4096
	h := harness.NewWithOptions(t, harness.Options{MaxRequestBodyBytes: limit})
	h.StageMockResponse(harness.CannedResponse{
		Method: http.MethodPost,
		Path:   "/v1/responses",
		Body:   `{"id":"resp_small","object":"response","output":[]}`,
	})

	if resp := h.PostJSON("/v1/responses", responsesBody(t, limit), nil); resp.StatusCode != http.StatusOK {
		t.Errorf("at the cap: status=%d want 200 body=%s", resp.StatusCode, resp.Body)
	}
	if resp := h.PostJSON("/v1/responses", responsesBody(t, limit+1), nil); resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Errorf("over the cap: status=%d want 413", resp.StatusCode)
	}
}
